//! Fast spatial polygon & edge index over rendered `landmass_polygons` and lake `polygon_rings`.
//! Unifies inland/water predicates, first-crossing tail scans, forward-cone coastline raycasts,
//! and inward/outward shoreline normal queries so rivers never disagree with rendered coastlines.

use super::ring_spatial::{GridParityRing, YStripRing};
pub use super::water_boundary_queries::mouth_target_for_waterbody;
use crate::core::{GeoBounds, WorldState};
use crate::gen::spline::Point2D;
use rustc_hash::FxHashMap;

#[derive(Clone, Copy, Debug)]
pub(super) struct EdgeRef {
    pub(super) ring_idx: usize,
    pub(super) seg_idx: usize,
    pub(super) a: Point2D,
    pub(super) b: Point2D,
}

/// The edges of a set of rings, grouped by the grid bucket they span: bucket `b` holds
/// `edges[offsets[b]..offsets[b + 1]]`, in ring order.
pub(super) struct RingGroup {
    offsets: Vec<u32>,
    edges: Vec<EdgeRef>,
}

impl RingGroup {
    /// The edges spanning grid bucket `b`, in ring order.
    #[inline]
    pub(super) fn bucket(&self, b: usize) -> &[EdgeRef] {
        &self.edges[self.offsets[b] as usize..self.offsets[b + 1] as usize]
    }
}

struct LakeEntry {
    wid: i32,
    ystrip: YStripRing,
    group: RingGroup,
}

pub struct WaterBoundaryIndex {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    pub(super) cols: usize,
    rows: usize,
    pub(super) m_per_deg_lat: f64,
    has_landmass_rings: bool,
    landmass_parity: GridParityRing,
    landmass: RingGroup,
    lakes: FxHashMap<i32, usize>,
    lake_entries: Vec<LakeEntry>,
    lake_cells: Vec<Vec<u32>>,
}

impl WaterBoundaryIndex {
    pub fn new(state: &WorldState, m_per_deg_lat: f64) -> Self {
        let bounds: &GeoBounds = &state.meta.bounds;
        let cols = 128usize;
        let rows = 96usize;
        let span_lon = (bounds.max_lon - bounds.min_lon).max(1e-6);
        let span_lat = (bounds.max_lat - bounds.min_lat).max(1e-6);
        let inv_dx = cols as f64 / span_lon;
        let inv_dy = rows as f64 / span_lat;

        let landmass = build_ring_group(
            &state.landmass_polygons,
            bounds.min_lon,
            bounds.min_lat,
            inv_dx,
            inv_dy,
            cols,
            rows,
        );
        let landmass_parity = GridParityRing::from_f64_rings(
            &state.landmass_polygons,
            bounds.min_lon,
            bounds.min_lat,
            inv_dx,
            inv_dy,
            cols,
            rows,
        );
        let has_landmass_rings = state.landmass_polygons.iter().any(|r| r.len() >= 3);

        let (lakes, lake_entries, lake_cells) = index_lakes(state, inv_dx, inv_dy, cols, rows);

        Self {
            min_lon: bounds.min_lon,
            min_lat: bounds.min_lat,
            inv_dx,
            inv_dy,
            cols,
            rows,
            m_per_deg_lat,
            has_landmass_rings,
            landmass_parity,
            landmass,
            lakes,
            lake_entries,
            lake_cells,
        }
    }

    #[inline]
    pub(super) fn m_per_deg_lon(&self, lat: f64) -> f64 {
        self.m_per_deg_lat * (lat * std::f64::consts::PI / 180.0).cos().max(0.15)
    }

    #[inline]
    pub(super) fn cell_range(&self, a: Point2D, b: Point2D) -> (usize, usize, usize, usize) {
        let x0 = ((a[0].min(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let x1 = ((a[0].max(b[0]) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let y0 = ((a[1].min(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        let y1 = ((a[1].max(b[1]) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        (x0, x1, y0, y1)
    }

    /// True iff `p` lies inside the rendered `landmass_polygons` (or always true if there is no ocean).
    #[inline]
    pub fn is_inside_landmass(&self, _state: &WorldState, p: Point2D) -> bool {
        if !self.has_landmass_rings {
            return true;
        }
        self.landmass_parity.contains(p)
    }

    /// True iff `p` lies inside the rendered `polygon_rings` of lake `wid`.
    #[inline]
    pub fn is_inside_lake(&self, _state: &WorldState, p: Point2D, wid: i32) -> bool {
        let Some(&idx) = self.lakes.get(&wid) else { return false };
        self.lake_entries[idx].ystrip.contains(p[0], p[1])
    }

    /// Returns `Some(wid)` if `p` lies inside any rendered lake ring.
    #[inline]
    pub fn containing_lake(&self, _state: &WorldState, p: Point2D) -> Option<i32> {
        if self.lake_entries.is_empty() {
            return None;
        }
        let gx = ((p[0] - self.min_lon) * self.inv_dx).floor().clamp(0.0, (self.cols - 1) as f64) as usize;
        let gy = ((p[1] - self.min_lat) * self.inv_dy).floor().clamp(0.0, (self.rows - 1) as f64) as usize;
        for &li in &self.lake_cells[gy * self.cols + gx] {
            let entry = &self.lake_entries[li as usize];
            if entry.ystrip.contains(p[0], p[1]) {
                return Some(entry.wid);
            }
        }
        None
    }

    /// True iff `p` lies strictly inside the rendered target water (`mouth_wid == 0` -> outside landmass;
    /// `mouth_wid >= 1` -> inside lake `mouth_wid` rings).
    #[inline]
    pub fn is_inside_target_water(&self, state: &WorldState, p: Point2D, mouth_wid: i32) -> bool {
        if mouth_wid == 0 {
            !self.is_inside_landmass(state, p)
        } else if mouth_wid >= 1 {
            self.is_inside_lake(state, p, mouth_wid)
        } else {
            false
        }
    }

    /// Computes unit normal pointing strictly INTO target water (`mouth_wid`) from edge `a -> b` at `shore_pt`.
    pub fn waterward_normal(&self, state: &WorldState, a: Point2D, b: Point2D, shore_pt: Point2D, mouth_wid: i32) -> [f64; 2] {
        let m_lon = self.m_per_deg_lon(shore_pt[1]);
        let tx = (b[0] - a[0]) * m_lon;
        let ty = (b[1] - a[1]) * self.m_per_deg_lat;
        let tl = (tx * tx + ty * ty).sqrt().max(1e-6);
        let n1 = [-ty / tl, tx / tl];
        let n2 = [ty / tl, -tx / tl];
        for probe in [25.0, 80.0, 220.0] {
            let p1 = [shore_pt[0] + n1[0] * probe / m_lon, shore_pt[1] + n1[1] * probe / self.m_per_deg_lat];
            let p2 = [shore_pt[0] + n2[0] * probe / m_lon, shore_pt[1] + n2[1] * probe / self.m_per_deg_lat];
            let in1 = self.is_inside_target_water(state, p1, mouth_wid);
            let in2 = self.is_inside_target_water(state, p2, mouth_wid);
            if in1 && !in2 {
                return n1;
            }
            if in2 && !in1 {
                return n2;
            }
        }
        n1
    }

    #[inline]
    pub(super) fn group_for(&self, mouth_wid: i32) -> Option<&RingGroup> {
        if mouth_wid == 0 {
            Some(&self.landmass)
        } else {
            self.lakes.get(&mouth_wid).map(|&idx| &self.lake_entries[idx].group)
        }
    }
}

/// Calls `visit(bucket, edge)` for every grid bucket each non-degenerate edge of `rings` spans,
/// edges in ring order.
fn for_each_edge_bucket(
    rings: &[Vec<[f64; 2]>],
    (min_lon, min_lat): (f64, f64),
    (inv_dx, inv_dy): (f64, f64),
    (cols, rows): (usize, usize),
    mut visit: impl FnMut(usize, EdgeRef),
) {
    for (ri, ring) in rings.iter().enumerate() {
        if ring.len() < 3 {
            continue;
        }
        for si in 0..ring.len() {
            let a = ring[si];
            let b = ring[(si + 1) % ring.len()];
            if (a[0] - b[0]).abs() + (a[1] - b[1]).abs() < 1e-12 {
                continue;
            }
            let x0 = ((a[0].min(b[0]) - min_lon) * inv_dx).floor().clamp(0.0, (cols - 1) as f64) as usize;
            let x1 = ((a[0].max(b[0]) - min_lon) * inv_dx).floor().clamp(0.0, (cols - 1) as f64) as usize;
            let y0 = ((a[1].min(b[1]) - min_lat) * inv_dy).floor().clamp(0.0, (rows - 1) as f64) as usize;
            let y1 = ((a[1].max(b[1]) - min_lat) * inv_dy).floor().clamp(0.0, (rows - 1) as f64) as usize;
            let eref = EdgeRef { ring_idx: ri, seg_idx: si, a, b };
            for gy in y0..=y1 {
                let row = gy * cols;
                for gx in x0..=x1 {
                    visit(row + gx, eref);
                }
            }
        }
    }
}

/// Indexes the edges of `rings` by the grid buckets they span: counts each bucket's edges, then
/// places them, so the whole index is two allocations.
fn build_ring_group(
    rings: &[Vec<[f64; 2]>],
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    rows: usize,
) -> RingGroup {
    let (origin, inv, dims) = ((min_lon, min_lat), (inv_dx, inv_dy), (cols, rows));
    let mut offsets = vec![0u32; cols * rows + 1];
    for_each_edge_bucket(rings, origin, inv, dims, |b, _| offsets[b + 1] += 1);
    for b in 1..offsets.len() {
        offsets[b] += offsets[b - 1];
    }
    let total = offsets[cols * rows] as usize;
    let Some(first) = rings.iter().find(|r| r.len() >= 3).map(|r| r[0]) else {
        return RingGroup { offsets, edges: Vec::new() };
    };
    let mut edges = vec![EdgeRef { ring_idx: 0, seg_idx: 0, a: first, b: first }; total];
    let mut cursor = offsets[..cols * rows].to_vec();
    for_each_edge_bucket(rings, origin, inv, dims, |b, eref| {
        edges[cursor[b] as usize] = eref;
        cursor[b] += 1;
    });
    RingGroup { offsets, edges }
}

/// Indexes every lake that has shoreline rings: lake id to entry, the entries themselves, and
/// for each grid cell the entries whose bounding box covers it.
fn index_lakes(
    state: &WorldState,
    inv_dx: f64,
    inv_dy: f64,
    cols: usize,
    rows: usize,
) -> (FxHashMap<i32, usize>, Vec<LakeEntry>, Vec<Vec<u32>>) {
    let bounds: &GeoBounds = &state.meta.bounds;
    let mut lakes = FxHashMap::default();
    let mut lake_entries = Vec::new();
    let mut lake_cells = vec![Vec::new(); cols * rows];
    let max_gx = (cols - 1) as isize;
    let max_gy = (rows - 1) as isize;
    for wb in &state.waterbodies {
        if wb.id >= 1 && !wb.polygon_rings.is_empty() {
            let ystrip = YStripRing::from_f64_rings(&wb.polygon_rings);
            let group = build_ring_group(
                &wb.polygon_rings,
                bounds.min_lon,
                bounds.min_lat,
                inv_dx,
                inv_dy,
                cols,
                rows,
            );
            let idx = lake_entries.len();
            if !ystrip.is_empty() {
                let x0 = (((ystrip.bb[0] - bounds.min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
                let x1 = (((ystrip.bb[2] - bounds.min_lon) * inv_dx).floor() as isize).clamp(0, max_gx) as usize;
                let y0 = (((ystrip.bb[1] - bounds.min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
                let y1 = (((ystrip.bb[3] - bounds.min_lat) * inv_dy).floor() as isize).clamp(0, max_gy) as usize;
                for gy in y0..=y1 {
                    let row = gy * cols;
                    for gx in x0..=x1 {
                        lake_cells[row + gx].push(idx as u32);
                    }
                }
            }
            lakes.insert(wb.id as i32, idx);
            lake_entries.push(LakeEntry { wid: wb.id as i32, ystrip, group });
        }
    }
    (lakes, lake_entries, lake_cells)
}
