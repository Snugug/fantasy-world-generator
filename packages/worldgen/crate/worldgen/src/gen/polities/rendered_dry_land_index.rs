//! Cached spatial index (`RenderedDryLandIndex`) accelerating `is_on_rendered_dry_land`
//! (landmass polygons, lakes, river `water_polygons` with habitable islands) and shoreline edge
//! queries from O(V_world) to O(1)-amortized across polities, roads, bridges, and rural economy.

use super::rendered_dry_land_build::build_index;
use crate::core::WorldState;
use crate::gen::hydrology::ring_spatial::{GridParityRing, YStripRing};
use crate::grid_buckets::GridBuckets;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

pub(super) const COLS: usize = 256;
pub(super) const ROWS: usize = 192;

#[derive(Clone, Copy, Debug)]
pub struct ShoreEdge {
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub is_ocean: bool,
}

pub(super) struct DryLandRiverPoly {
    pub(super) outer: YStripRing,
    pub(super) habitable_islands: Vec<YStripRing>,
}

pub struct RenderedDryLandIndex {
    pub(super) stamp: [usize; 8],
    pub(super) has_landmass: bool,
    pub(super) frame: GridFrame,
    pub(super) landmass: GridParityRing,
    pub(super) lakes: Vec<YStripRing>,
    pub(super) lake_cells: GridBuckets<u32>,
    pub(super) river_polys: Vec<DryLandRiverPoly>,
    pub(super) river_poly_cells: GridBuckets<u32>,
    pub(super) salt_shore_buckets: GridBuckets<ShoreEdge>,
    pub(super) cell_may_have_water: Vec<u8>,
}

/// The `COLS`×`ROWS` grid over the map's bounds.
#[derive(Clone, Copy)]
pub(super) struct GridFrame {
    pub(super) min_lon: f64,
    pub(super) min_lat: f64,
    pub(super) inv_dx: f64,
    pub(super) inv_dy: f64,
}

impl GridFrame {
    /// The grid column of `lon`, clamped onto the grid.
    #[inline]
    pub(super) fn col(&self, lon: f64) -> usize {
        (((lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (COLS - 1) as isize) as usize
    }

    /// The grid row of `lat`, clamped onto the grid.
    #[inline]
    pub(super) fn row(&self, lat: f64) -> usize {
        (((lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (ROWS - 1) as isize) as usize
    }

    /// The grid cells (row by row) of the box from `lo` to `hi`.
    pub(super) fn cells_of_box(self, lo: [f64; 2], hi: [f64; 2]) -> impl Iterator<Item = usize> {
        let (x0, x1, y0, y1) = (self.col(lo[0]), self.col(hi[0]), self.row(lo[1]), self.row(hi[1]));
        (y0..=y1).flat_map(move |gy| (x0..=x1).map(move |gx| gy * COLS + gx))
    }
}

static SHARED_DRY_IDX: Mutex<Option<Arc<RenderedDryLandIndex>>> = Mutex::new(None);

thread_local! {
    static LAST_DRY_IDX: RefCell<Option<Arc<RenderedDryLandIndex>>> = const { RefCell::new(None) };
}

fn compute_stamp(state: &WorldState) -> [usize; 8] {
    let lm_ptr = state.landmass_polygons.as_ptr() as usize;
    let lm_len = state.landmass_polygons.len();
    let lm_first = state.landmass_polygons.first().map_or(0, |r| r.len());
    let wb_ptr = state.waterbodies.as_ptr() as usize;
    let wb_len = state.waterbodies.len();
    let rv_ptr = state.rivers.as_ptr() as usize;
    let rv_len = state.rivers.len();
    let rv_first_wp = state
        .rivers
        .first()
        .and_then(|r| r.water_polygons.as_ref())
        .map_or(0, |p| p.len());
    [lm_ptr, lm_len, lm_first, wb_ptr, wb_len, rv_ptr, rv_len, rv_first_wp]
}

pub fn get_rendered_dry_land_index(state: &WorldState) -> Arc<RenderedDryLandIndex> {
    let st = compute_stamp(state);
    if let Some(hit) = LAST_DRY_IDX.with(|c| c.borrow().as_ref().filter(|x| x.stamp == st).cloned()) {
        return hit;
    }
    if let Some(hit) = SHARED_DRY_IDX.lock().unwrap().as_ref().filter(|x| x.stamp == st).cloned() {
        LAST_DRY_IDX.with(|c| *c.borrow_mut() = Some(hit.clone()));
        return hit;
    }
    let built = Arc::new(build_index(state, st));
    *SHARED_DRY_IDX.lock().unwrap() = Some(built.clone());
    LAST_DRY_IDX.with(|c| *c.borrow_mut() = Some(built.clone()));
    built
}

impl RenderedDryLandIndex {
    #[inline]
    pub fn is_dry_land(&self, lon: f64, lat: f64) -> bool {
        if !self.has_landmass {
            return true;
        }
        let ci = self.frame.row(lat) * COLS + self.frame.col(lon);
        if self.cell_may_have_water[ci] == 0 {
            return true;
        }
        if !self.landmass.contains([lon, lat]) {
            return false;
        }

        for &li in self.lake_cells.of(ci) {
            if self.lakes[li as usize].contains(lon, lat) {
                return false;
            }
        }
        for &pi in self.river_poly_cells.of(ci) {
            let rp = &self.river_polys[pi as usize];
            if rp.outer.contains(lon, lat) {
                let on_habitable = rp.habitable_islands.iter().any(|isl| isl.contains(lon, lat));
                if !on_habitable {
                    return false;
                }
            }
        }
        true
    }

    /// Whether `p` is in the sea or a lake with none of that water's shore inside the box reaching
    /// `reach` degrees to each side of it, so that [`Self::is_dry_land`] is false at every point
    /// of the box: with no edge of the shore in it, the whole box lies on `p`'s side of the shore.
    pub fn in_water_with_no_shore_within(&self, p: [f64; 2], reach: [f64; 2]) -> bool {
        if !self.has_landmass {
            return false;
        }
        let (lo, hi) = ([p[0] - reach[0], p[1] - reach[1]], [p[0] + reach[0], p[1] + reach[1]]);
        if self.landmass.contains(p) {
            let ci = self.frame.row(p[1]) * COLS + self.frame.col(p[0]);
            let lake_around = |li: &u32| {
                let lake = &self.lakes[*li as usize];
                lake.contains(p[0], p[1]) && !lake.any_edge_near_box(lo, hi)
            };
            return self.lake_cells.of(ci).iter().any(lake_around);
        }
        let misses = |e: &ShoreEdge| {
            e.a[0].max(e.b[0]) < lo[0] || e.a[0].min(e.b[0]) > hi[0] || e.a[1].max(e.b[1]) < lo[1] || e.a[1].min(e.b[1]) > hi[1]
        };
        self.frame.cells_of_box(lo, hi).all(|ci| {
            self.cell_may_have_water[ci] != 0 && self.salt_shore_buckets.of(ci).iter().all(|e| !e.is_ocean || misses(e))
        })
    }

    /// True when `(lon, lat)` is inside a landmass polygon and outside every lake (allowing river
    /// water polygons so railway bridge fairing can distinguish bridgeable rivers from ocean/lakes).
    #[inline]
    pub fn is_land_not_ocean_or_lake(&self, lon: f64, lat: f64) -> bool {
        if !self.has_landmass {
            return true;
        }
        let ci = self.frame.row(lat) * COLS + self.frame.col(lon);
        if self.cell_may_have_water[ci] == 0 {
            return true;
        }
        if !self.landmass.contains([lon, lat]) {
            return false;
        }
        !self.lake_cells.of(ci).iter().any(|&li| self.lakes[li as usize].contains(lon, lat))
    }

    /// Fast O(1)-grid early-exit check: returns `false` only when every grid cell touched by the
    /// segment's bounding box is guaranteed 100% strictly dry interior land (zero ocean, shore edges,
    /// lakes, or river water polygons).
    #[inline]
    pub fn bbox_may_have_water(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        if !self.has_landmass {
            return false;
        }
        let (lo, hi) = ([a[0].min(b[0]), a[1].min(b[1])], [a[0].max(b[0]), a[1].max(b[1])]);
        self.frame.cells_of_box(lo, hi).any(|ci| self.cell_may_have_water[ci] != 0)
    }

    /// Visits all ocean & saltwater-lake shoreline edges whose grid cells overlap
    /// `[lon - pad_lon, lon + pad_lon] x [lat - pad_lat, lat + pad_lat]`.
    pub fn for_each_salt_shore_edge(
        &self,
        lon: f64,
        lat: f64,
        pad_lon: f64,
        pad_lat: f64,
        mut f: impl FnMut(ShoreEdge),
    ) {
        for ci in self.frame.cells_of_box([lon - pad_lon, lat - pad_lat], [lon + pad_lon, lat + pad_lat]) {
            for &edge in self.salt_shore_buckets.of(ci) {
                f(edge);
            }
        }
    }
}
