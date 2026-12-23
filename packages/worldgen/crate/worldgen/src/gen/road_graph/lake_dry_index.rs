//! Fast cached index over non-ocean `waterbodies.polygon_rings` (Marching-Squares smoothed lakes)
//! so land road graphs and rural spurs NEVER cut across open lake water (`Lake Resalers` class)
//! even where a smoothed lake contour protrudes past raw Voronoi lake cells.

use crate::core::{WaterbodyKind, WorldState};
use crate::gen::hydrology::ring_spatial::YStripRing;
use crate::gen::spline::Point2D;
use std::cell::RefCell;
use std::sync::{Arc, Mutex};

pub struct LakePolygonIndex {
    stamp: [usize; 5],
    global_bb: [f64; 4],
    lakes: Vec<YStripRing>,
}

static SHARED_LAKE_IDX: Mutex<Option<Arc<LakePolygonIndex>>> = Mutex::new(None);

thread_local! {
    static LAST_LAKE_IDX: RefCell<Option<Arc<LakePolygonIndex>>> = const { RefCell::new(None) };
}

pub(crate) fn clear_lake_polygon_index_tls() {
    LAST_LAKE_IDX.with(|c| *c.borrow_mut() = None);
}

pub(crate) fn clear_lake_polygon_index_global() {
    *SHARED_LAKE_IDX.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn compute_stamp(state: &WorldState) -> [usize; 5] {
    let ptr = state.waterbodies.as_ptr() as usize;
    let len = state.waterbodies.len();
    let first_rings = state.waterbodies.first().map_or(0, |w| w.polygon_rings.len());
    let seed = state.meta.world_seed as usize;
    let min_lon = state.meta.bounds.min_lon.to_bits() as usize;
    [ptr, len, first_rings, seed, min_lon]
}

pub fn get_lake_polygon_index(state: &WorldState) -> Arc<LakePolygonIndex> {
    let st = compute_stamp(state);
    if let Some(hit) = LAST_LAKE_IDX.with(|c| c.borrow().as_ref().filter(|x| x.stamp == st).cloned()) {
        return hit;
    }
    if let Some(hit) = SHARED_LAKE_IDX.lock().unwrap().as_ref().filter(|x| x.stamp == st).cloned() {
        LAST_LAKE_IDX.with(|c| *c.borrow_mut() = Some(hit.clone()));
        return hit;
    }
    let mut lakes = Vec::new();
    let mut gbb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean || wb.polygon_rings.is_empty() {
            continue;
        }
        let ys = YStripRing::from_f64_rings(&wb.polygon_rings);
        if ys.is_empty() {
            continue;
        }
        gbb[0] = gbb[0].min(ys.bb[0]);
        gbb[1] = gbb[1].min(ys.bb[1]);
        gbb[2] = gbb[2].max(ys.bb[2]);
        gbb[3] = gbb[3].max(ys.bb[3]);
        lakes.push(ys);
    }
    let built = Arc::new(LakePolygonIndex { stamp: st, global_bb: gbb, lakes });
    *SHARED_LAKE_IDX.lock().unwrap() = Some(built.clone());
    LAST_LAKE_IDX.with(|c| *c.borrow_mut() = Some(built.clone()));
    built
}

impl LakePolygonIndex {

    #[inline]
    pub fn point_in_any_lake(&self, lon: f64, lat: f64) -> bool {
        if self.lakes.is_empty()
            || lon < self.global_bb[0]
            || lon > self.global_bb[2]
            || lat < self.global_bb[1]
            || lat > self.global_bb[3]
        {
            return false;
        }
        for lake in &self.lakes {
            if lake.contains(lon, lat) {
                return true;
            }
        }
        false
    }

    /// Fast O(L) bbox early-exit check: true iff segment `[p0, p1]`'s bbox overlaps any lake bbox.
    #[inline]
    pub fn bbox_hits_any_lake(&self, p0: Point2D, p1: Point2D) -> bool {
        if self.lakes.is_empty() {
            return false;
        }
        let min_x = p0[0].min(p1[0]);
        let max_x = p0[0].max(p1[0]);
        let min_y = p0[1].min(p1[1]);
        let max_y = p0[1].max(p1[1]);
        if max_x < self.global_bb[0] || min_x > self.global_bb[2] || max_y < self.global_bb[1] || min_y > self.global_bb[3] {
            return false;
        }
        self.lakes
            .iter()
            .any(|lake| !(max_x < lake.bb[0] || min_x > lake.bb[2] || max_y < lake.bb[1] || min_y > lake.bb[3]))
    }

    /// True if segment `[p0, p1]` enters any smoothed lake polygon ring.
    pub fn segment_crosses_any_lake(&self, p0: Point2D, p1: Point2D) -> bool {
        if self.lakes.is_empty() {
            return false;
        }
        let min_x = p0[0].min(p1[0]);
        let max_x = p0[0].max(p1[0]);
        let min_y = p0[1].min(p1[1]);
        let max_y = p0[1].max(p1[1]);
        if max_x < self.global_bb[0] || min_x > self.global_bb[2] || max_y < self.global_bb[1] || min_y > self.global_bb[3] {
            return false;
        }
        let dx = p1[0] - p0[0];
        let dy = p1[1] - p0[1];
        let span = (dx * dx + dy * dy).sqrt();
        let steps = ((span / 0.0005).ceil() as usize).clamp(4, 64);
        let inv_steps = 1.0 / steps as f64;
        for lake in &self.lakes {
            if max_x < lake.bb[0] || min_x > lake.bb[2] || max_y < lake.bb[1] || min_y > lake.bb[3] {
                continue;
            }
            for s in 0..=steps {
                let t = s as f64 * inv_steps;
                if lake.contains(p0[0] + dx * t, p0[1] + dy * t) {
                    return true;
                }
            }
        }
        false
    }
}
