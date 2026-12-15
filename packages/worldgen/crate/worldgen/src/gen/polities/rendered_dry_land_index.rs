//! Cached spatial index (`RenderedDryLandIndex`) accelerating `is_on_rendered_dry_land`
//! (landmass polygons, lakes, river `water_polygons` with habitable islands) and shoreline edge
//! queries from O(V_world) to O(1)-amortized across polities, roads, bridges, and rural economy.

use crate::core::{RiverIslandKind, WaterbodyKind, WorldState};
use crate::gen::hydrology::ring_spatial::{collect_covered_grid_cells_f32, GridParityRing, YStripRing};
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
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    landmass: GridParityRing,
    lakes: Vec<YStripRing>,
    lake_cells: Vec<Vec<u32>>,
    river_polys: Vec<DryLandRiverPoly>,
    river_poly_cells: Vec<Vec<u32>>,
    salt_shore_buckets: Vec<Vec<ShoreEdge>>,
    cell_may_have_water: Vec<u8>,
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
    let min_lon = b.min_lon;
    let min_lat = b.min_lat;
    let inv_dx = COLS as f64 / (b.max_lon - b.min_lon).max(1e-6);
    let inv_dy = ROWS as f64 / (b.max_lat - b.min_lat).max(1e-6);
    let has_landmass = !state.landmass_polygons.is_empty();

    let landmass = GridParityRing::from_f64_rings(
        &state.landmass_polygons,
        min_lon,
        min_lat,
        inv_dx,
        inv_dy,
        COLS,
        ROWS,
    );

    let max_gx = (COLS - 1) as isize;
    let max_gy = (ROWS - 1) as isize;
    let mut lakes = Vec::new();
    let mut lake_cells = vec![Vec::new(); COLS * ROWS];
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean || wb.polygon_rings.is_empty() {
            continue;
        }
        let ys = YStripRing::from_f64_rings(&wb.polygon_rings);
        if ys.is_empty() {
            continue;
        }
        let idx = lakes.len() as u32;
        let x0 = (((ys.bb[0] - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let x1 = (((ys.bb[2] - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let y0 = (((ys.bb[1] - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        let y1 = (((ys.bb[3] - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        for gy in y0..=y1 {
            let row = gy * COLS;
            for gx in x0..=x1 {
                lake_cells[row + gx].push(idx);
            }
        }
        lakes.push(ys);
    }

    let mut river_polys = Vec::new();
    let mut river_poly_cells = vec![Vec::new(); COLS * ROWS];
    let mut covered_scratch = Vec::with_capacity(64);
    for river in &state.rivers {
        let Some(ref polys) = river.water_polygons else { continue };
        for poly in polys {
            if poly.outer_ring.len() < 6 {
                continue;
            }
            let outer = YStripRing::from_f32_flat(&poly.outer_ring[..]);
            if outer.is_empty() {
                continue;
            }
            let mut habitable_islands = Vec::new();
            for (idx, isl) in poly.islands.iter().enumerate() {
                let is_bar = poly
                    .island_kinds
                    .get(idx)
                    .is_some_and(|k| *k == RiverIslandKind::GravelBar);
                if !is_bar && isl.len() >= 6 {
                    let iys = YStripRing::from_f32_flat(&isl[..]);
                    if !iys.is_empty() {
                        habitable_islands.push(iys);
                    }
                }
            }
            let pi = river_polys.len() as u32;
            collect_covered_grid_cells_f32(
                &poly.outer_ring[..],
                &outer,
                min_lon,
                min_lat,
                inv_dx,
                inv_dy,
                COLS,
                ROWS,
                &mut covered_scratch,
            );
            for &ci in &covered_scratch {
                river_poly_cells[ci].push(pi);
            }
            river_polys.push(DryLandRiverPoly { outer, habitable_islands });
        }
    }

    let mut salt_shore_buckets = vec![Vec::new(); COLS * ROWS];
    let mut insert_ring_edges = |ring: &[[f64; 2]], is_ocean: bool| {
        let n = ring.len();
        if n < 3 {
            return;
        }
        for i in 0..n {
            let a = ring[i];
            let b = ring[(i + 1) % n];
            let x0 = (((a[0].min(b[0]) - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
            let x1 = (((a[0].max(b[0]) - min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
            let y0 = (((a[1].min(b[1]) - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
            let y1 = (((a[1].max(b[1]) - min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
            let e = ShoreEdge { a, b, is_ocean };
            for gy in y0..=y1 {
                let row = gy * COLS;
                for gx in x0..=x1 {
                    salt_shore_buckets[row + gx].push(e);
                }
            }
        }
    };
    for ring in &state.landmass_polygons {
        insert_ring_edges(ring, true);
    }
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::SaltwaterLake {
            for ring in &wb.polygon_rings {
                insert_ring_edges(ring, false);
            }
        }
    }

    let mut cell_may_have_water = vec![0u8; COLS * ROWS];
    if has_landmass {
        let dx = 1.0 / inv_dx;
        let dy = 1.0 / inv_dy;
        for gy in 0..ROWS {
            let cy = min_lat + (gy as f64 + 0.5) * dy;
            let row = gy * COLS;
            for gx in 0..COLS {
                let ci = row + gx;
                if !salt_shore_buckets[ci].is_empty()
                    || !lake_cells[ci].is_empty()
                    || !river_poly_cells[ci].is_empty()
                    || !landmass.contains([min_lon + (gx as f64 + 0.5) * dx, cy])
                {
                    cell_may_have_water[ci] = 1;
                }
            }
        }
    }

    RenderedDryLandIndex {
        stamp,
        has_landmass,
        min_lon,
        min_lat,
        inv_dx,
        inv_dy,
        landmass,
        lakes,
        lake_cells,
        river_polys,
        river_poly_cells,
        salt_shore_buckets,
        cell_may_have_water,
    }
}

impl RenderedDryLandIndex {
    #[inline]
    pub fn is_dry_land(&self, lon: f64, lat: f64) -> bool {
        if !self.has_landmass {
            return true;
        }
        let gx = (((lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (COLS - 1) as isize) as usize;
        let gy = (((lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (ROWS - 1) as isize) as usize;
        let ci = gy * COLS + gx;
        if self.cell_may_have_water[ci] == 0 {
            return true;
        }
        if !self.landmass.contains([lon, lat]) {
            return false;
        }

        for &li in &self.lake_cells[ci] {
            if self.lakes[li as usize].contains(lon, lat) {
                return false;
            }
        }
        for &pi in &self.river_poly_cells[ci] {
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

    /// True when `(lon, lat)` is inside a landmass polygon and outside every lake (allowing river
    /// water polygons so railway bridge fairing can distinguish bridgeable rivers from ocean/lakes).
    #[inline]
    pub fn is_land_not_ocean_or_lake(&self, lon: f64, lat: f64) -> bool {
        if !self.has_landmass {
            return true;
        }
        let gx = (((lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, (COLS - 1) as isize) as usize;
        let gy = (((lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, (ROWS - 1) as isize) as usize;
        let ci = gy * COLS + gx;
        if self.cell_may_have_water[ci] == 0 {
            return true;
        }
        if !self.landmass.contains([lon, lat]) {
            return false;
        }
        !self.lake_cells[ci].iter().any(|&li| self.lakes[li as usize].contains(lon, lat))
    }

    /// Fast O(1)-grid early-exit check: returns `false` only when every grid cell touched by the
    /// segment's bounding box is guaranteed 100% strictly dry interior land (zero ocean, shore edges,
    /// lakes, or river water polygons).
    #[inline]
    pub fn bbox_may_have_water(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        if !self.has_landmass {
            return false;
        }
        let max_gx = (COLS - 1) as isize;
        let max_gy = (ROWS - 1) as isize;
        let x0 = (((a[0].min(b[0]) - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let x1 = (((a[0].max(b[0]) - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let y0 = (((a[1].min(b[1]) - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        let y1 = (((a[1].max(b[1]) - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        for gy in y0..=y1 {
            let row = gy * COLS;
            for gx in x0..=x1 {
                if self.cell_may_have_water[row + gx] != 0 {
                    return true;
                }
            }
        }
        false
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
        let max_gx = (COLS - 1) as isize;
        let max_gy = (ROWS - 1) as isize;
        let x0 = (((lon - pad_lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let x1 = (((lon + pad_lon - self.min_lon) * self.inv_dx).floor() as isize).clamp(0, max_gx) as usize;
        let y0 = (((lat - pad_lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        let y1 = (((lat + pad_lat - self.min_lat) * self.inv_dy).floor() as isize).clamp(0, max_gy) as usize;
        for gy in y0..=y1 {
            let row = gy * COLS;
            for gx in x0..=x1 {
                for &edge in &self.salt_shore_buckets[row + gx] {
                    f(edge);
                }
            }
        }
    }
}
