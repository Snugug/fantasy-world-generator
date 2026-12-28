//! Cached spatial index (`RenderedDryLandIndex`) accelerating `is_on_rendered_dry_land`
//! (landmass polygons, lakes, river `water_polygons` with habitable islands) and shoreline edge
//! queries from O(V_world) to O(1)-amortized across polities, roads, bridges, and rural economy.

use crate::core::{RiverIslandKind, WaterbodyKind, WorldState};
use crate::grid_buckets::GridBuckets;
use crate::gen::hydrology::ring_spatial::{collect_covered_grid_cells_f32, GridParityRing, YStripRing};
use rayon::prelude::*;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

const COLS: usize = 256;
const ROWS: usize = 192;

#[derive(Clone, Copy, Debug)]
pub struct ShoreEdge {
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub is_ocean: bool,
}

struct DryLandRiverPoly {
    outer: YStripRing,
    habitable_islands: Vec<YStripRing>,
}

pub struct RenderedDryLandIndex {
    stamp: [usize; 8],
    has_landmass: bool,
    frame: GridFrame,
    landmass: GridParityRing,
    lakes: Vec<YStripRing>,
    lake_cells: GridBuckets<u32>,
    river_polys: Vec<DryLandRiverPoly>,
    river_poly_cells: GridBuckets<u32>,
    salt_shore_buckets: GridBuckets<ShoreEdge>,
    cell_may_have_water: Vec<u8>,
}

/// The `COLS`×`ROWS` grid over the map's bounds.
#[derive(Clone, Copy)]
struct GridFrame {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
}

impl GridFrame {
    /// The grid column of `lon`, clamped onto the grid.
    #[inline]
    fn col(&self, lon: f64) -> usize {
        (((lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (COLS - 1) as isize) as usize
    }

    /// The grid row of `lat`, clamped onto the grid.
    #[inline]
    fn row(&self, lat: f64) -> usize {
        (((lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (ROWS - 1) as isize) as usize
    }

    /// The grid cells (row by row) of the box from `lo` to `hi`.
    fn cells_of_box(self, lo: [f64; 2], hi: [f64; 2]) -> impl Iterator<Item = usize> {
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

fn build_index(state: &WorldState, stamp: [usize; 8]) -> RenderedDryLandIndex {
    let b = &state.meta.bounds;
    let frame = GridFrame {
        min_lon: b.min_lon,
        min_lat: b.min_lat,
        inv_dx: COLS as f64 / (b.max_lon - b.min_lon).max(1e-6),
        inv_dy: ROWS as f64 / (b.max_lat - b.min_lat).max(1e-6),
    };
    let has_landmass = !state.landmass_polygons.is_empty();
    let build_landmass = || {
        let GridFrame { min_lon, min_lat, inv_dx, inv_dy } = frame;
        GridParityRing::from_f64_rings(&state.landmass_polygons, min_lon, min_lat, inv_dx, inv_dy, COLS, ROWS)
    };
    // Avoid nested Rayon fork-join when already running on a worker thread (prevents work-stealing
    // stack inversion if called lazily from inside a per-city task).
    let ((landmass, (lakes, lake_cells)), ((river_polys, river_poly_cells), salt_shore_buckets)) =
        if rayon::current_thread_index().is_some() {
            ((build_landmass(), index_lakes(state, frame)), (index_river_polys(state, frame), index_salt_shore_edges(state, frame)))
        } else {
            rayon::join(
                || rayon::join(build_landmass, || index_lakes(state, frame)),
                || rayon::join(|| index_river_polys(state, frame), || index_salt_shore_edges(state, frame)),
            )
        };
    let mut index = RenderedDryLandIndex {
        stamp,
        has_landmass,
        frame,
        landmass,
        lakes,
        lake_cells,
        river_polys,
        river_poly_cells,
        salt_shore_buckets,
        cell_may_have_water: vec![0u8; COLS * ROWS],
    };
    if has_landmass {
        index.mark_cells_that_may_have_water();
    }
    index
}

/// Every lake's outline, and the grid cells its bounding box covers.
fn index_lakes(state: &WorldState, frame: GridFrame) -> (Vec<YStripRing>, GridBuckets<u32>) {
    let lakes: Vec<YStripRing> = state
        .waterbodies
        .iter()
        .filter(|wb| wb.kind != WaterbodyKind::Ocean && !wb.polygon_rings.is_empty())
        .map(|wb| YStripRing::from_f64_rings(&wb.polygon_rings))
        .filter(|ys| !ys.is_empty())
        .collect();
    let lake_cells = GridBuckets::build(COLS * ROWS, || {
        lakes.iter().enumerate().flat_map(move |(idx, ys)| {
            frame.cells_of_box([ys.bb[0], ys.bb[1]], [ys.bb[2], ys.bb[3]]).map(move |ci| (ci, idx as u32))
        })
    });
    (lakes, lake_cells)
}

/// Every river water polygon (with its habitable islands), and the grid cells it covers.
fn index_river_polys(state: &WorldState, frame: GridFrame) -> (Vec<DryLandRiverPoly>, GridBuckets<u32>) {
    let mut river_polys = Vec::new();
    let mut covered_pairs: Vec<(u32, u32)> = Vec::new();
    let mut covered_scratch = Vec::with_capacity(64);
    let water_polys = state.rivers.iter().filter_map(|r| r.water_polygons.as_ref()).flatten();
    for poly in water_polys.filter(|p| p.outer_ring.len() >= 6) {
        let outer = YStripRing::from_f32_flat(&poly.outer_ring[..]);
        if outer.is_empty() {
            continue;
        }
        let habitable_islands = poly
            .islands
            .iter()
            .enumerate()
            .filter(|&(idx, isl)| !poly.island_kinds.get(idx).is_some_and(|k| *k == RiverIslandKind::GravelBar) && isl.len() >= 6)
            .map(|(_, isl)| YStripRing::from_f32_flat(&isl[..]))
            .filter(|iys| !iys.is_empty())
            .collect();
        let pi = river_polys.len() as u32;
        let GridFrame { min_lon, min_lat, inv_dx, inv_dy } = frame;
        collect_covered_grid_cells_f32(&poly.outer_ring[..], &outer, [min_lon, min_lat], [inv_dx, inv_dy], [COLS, ROWS], &mut covered_scratch);
        covered_pairs.extend(covered_scratch.iter().map(|&ci| (ci as u32, pi)));
        river_polys.push(DryLandRiverPoly { outer, habitable_islands });
    }
    let cells = GridBuckets::build(COLS * ROWS, || covered_pairs.iter().map(|&(ci, pi)| (ci as usize, pi)));
    (river_polys, cells)
}

/// The edges of the landmass outlines (ocean shore) and saltwater lake outlines, by every grid
/// cell their bounding boxes cover.
fn index_salt_shore_edges(state: &WorldState, frame: GridFrame) -> GridBuckets<ShoreEdge> {
    let salt_lakes = state.waterbodies.iter().filter(|wb| wb.kind == WaterbodyKind::SaltwaterLake);
    let rings: Vec<(&[[f64; 2]], bool)> = state
        .landmass_polygons
        .iter()
        .map(|r| (r.as_slice(), true))
        .chain(salt_lakes.flat_map(|wb| wb.polygon_rings.iter().map(|r| (r.as_slice(), false))))
        .filter(|(ring, _)| ring.len() >= 3)
        .collect();
    GridBuckets::build(COLS * ROWS, || {
        rings.iter().flat_map(move |&(ring, is_ocean)| {
            let n = ring.len();
            (0..n).flat_map(move |i| {
                let (a, b) = (ring[i], ring[(i + 1) % n]);
                let e = ShoreEdge { a, b, is_ocean };
                let (lo, hi) = ([a[0].min(b[0]), a[1].min(b[1])], [a[0].max(b[0]), a[1].max(b[1])]);
                frame.cells_of_box(lo, hi).map(move |ci| (ci, e))
            })
        })
    })
}

impl RenderedDryLandIndex {
    /// Marks every grid cell holding shore, lake or river water, or whose center is off the land,
    /// row by row in parallel.
    fn mark_cells_that_may_have_water(&mut self) {
        let f = self.frame;
        let dx = 1.0 / f.inv_dx;
        let dy = 1.0 / f.inv_dy;
        let mut marks = std::mem::take(&mut self.cell_may_have_water);
        let this = &*self;
        let mark_row = |(gy, row_marks): (usize, &mut [u8])| {
            let cy = f.min_lat + (gy as f64 + 0.5) * dy;
            let row = gy * COLS;
            for (gx, mark) in row_marks.iter_mut().enumerate() {
                let ci = row + gx;
                if !this.salt_shore_buckets.of(ci).is_empty()
                    || !this.lake_cells.of(ci).is_empty()
                    || !this.river_poly_cells.of(ci).is_empty()
                    || !this.landmass.contains([f.min_lon + (gx as f64 + 0.5) * dx, cy])
                {
                    *mark = 1;
                }
            }
        };
        if rayon::current_thread_index().is_some() {
            marks.chunks_mut(COLS).enumerate().for_each(mark_row);
        } else {
            marks.par_chunks_mut(COLS).enumerate().for_each(mark_row);
        }
        self.cell_may_have_water = marks;
    }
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
