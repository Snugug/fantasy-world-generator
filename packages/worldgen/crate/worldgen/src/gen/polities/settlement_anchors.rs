//! Where settlements look for an anchor: the river mouths of the coastal cells, and every river
//! vertex (of rivers of four or more vertices) and every shoreline point of the world, filed in
//! latitude bands so an anchor reads only the points near its cell. A search reads the points it
//! finds in their order in the world, so it picks exactly what a scan over every point would.

use super::resolve_settlement_anchor::is_coastal_land_cell;
use crate::core::WorldState;
use rustc_hash::FxHashMap;
use std::cell::RefCell;

/// What settlement anchoring reads of the world's rivers and shores.
pub struct SettlementAnchors {
    /// Coastal cells that host an ocean river mouth (and flanking coastal reach cells) -> exact
    /// shoreline mouth point, so coastal river-mouth ports anchor right onto their bank/waterfront.
    pub river_mouth_by_cell: FxHashMap<usize, [f64; 2]>,
    pub index: AnchorIndex,
}

impl SettlementAnchors {
    pub fn new(state: &WorldState) -> Self {
        SettlementAnchors { river_mouth_by_cell: river_mouth_by_cell(state), index: AnchorIndex::new(state) }
    }
}

fn river_mouth_by_cell(state: &WorldState) -> FxHashMap<usize, [f64; 2]> {
    let mut river_mouth_by_cell: FxHashMap<usize, [f64; 2]> = FxHashMap::default();
    for river in &state.rivers {
        if river.mouth_waterbody_id != 0 || river.coordinates.len() < 4 {
            continue;
        }
        let vc = river.coordinates.len() >> 1;
        // Prefer exact shoreline mouth point (second-to-last vertex before seaward ext_pt) or opening span midpoint.
        let mouth_pt = river
            .mouth_opening_span
            .map(|sp| [(sp[0][0] + sp[1][0]) * 0.5, (sp[0][1] + sp[1][1]) * 0.5])
            .unwrap_or([river.coordinates[(vc - 2) * 2] as f64, river.coordinates[(vc - 2) * 2 + 1] as f64]);
        let start_v = vc.saturating_sub(5);
        for vi in (start_v..vc).rev() {
            let px = river.coordinates[vi * 2] as f64;
            let py = river.coordinates[vi * 2 + 1] as f64;
            let c_pre = state.mesh.nearest_cell(px, py, 0);
            if is_coastal_land_cell(state, c_pre) {
                river_mouth_by_cell.entry(c_pre).or_insert(mouth_pt);
            }
        }
    }
    river_mouth_by_cell
}

/// Points filed by latitude band: each point is its index in the order it was given.
struct LatBands {
    min_lat: f64,
    band_deg: f64,
    /// Band `b` holds `items[starts[b]..starts[b + 1]]`, ascending.
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl LatBands {
    /// Files the points of latitudes `lats` (read once to size the bands, once to count, once to file).
    fn build(lats: impl Iterator<Item = f64> + Clone, band_deg: f64) -> Self {
        let min_lat = lats.clone().fold(f64::INFINITY, f64::min);
        let max_lat = lats.clone().fold(f64::NEG_INFINITY, f64::max);
        let mut bands = Self { min_lat, band_deg, starts: Vec::new(), items: Vec::new() };
        let count = if max_lat >= min_lat { bands.band_of(max_lat) + 1 } else { 0 };
        bands.starts = vec![0; count + 1];
        for lat in lats.clone() {
            let b = bands.band_of(lat);
            bands.starts[b + 1] += 1;
        }
        for b in 0..count {
            bands.starts[b + 1] += bands.starts[b];
        }
        // Filling band `b` advances `next[b]` from its start to its end.
        let mut next = bands.starts.clone();
        bands.items = vec![0; bands.starts[count] as usize];
        for (i, lat) in lats.enumerate() {
            let b = bands.band_of(lat);
            bands.items[next[b] as usize] = i as u32;
            next[b] += 1;
        }
        bands
    }

    fn band_of(&self, lat: f64) -> usize {
        ((lat - self.min_lat) / self.band_deg).floor().max(0.0) as usize
    }

    /// Appends to `out` every point of the bands that latitudes `lat0..=lat1` fall in.
    fn extend_near(&self, lat0: f64, lat1: f64, out: &mut Vec<u32>) {
        let bands = self.starts.len().saturating_sub(1);
        if bands == 0 || lat1 < self.min_lat {
            return;
        }
        let (b0, b1) = (self.band_of(lat0), self.band_of(lat1).min(bands - 1));
        for b in b0..=b1 {
            out.extend_from_slice(&self.items[self.starts[b] as usize..self.starts[b + 1] as usize]);
        }
    }
}

/// The river vertices and shoreline points of a world, filed for settlement anchoring.
pub struct AnchorIndex {
    rivers: LatBands,
    /// The first vertex (in the order filed) of each river; rivers of fewer than four vertices file none.
    river_starts: Vec<u32>,
    shore: LatBands,
    /// The first point (in the order filed) of each landmass ring.
    ring_starts: Vec<u32>,
    found: RefCell<Vec<u32>>,
}

/// The band height, in degrees: about the reach of the river search (11 km) on `state`'s planet.
fn band_deg(state: &WorldState) -> f64 {
    11_000.0 / (state.meta.planet_radius_meters * std::f64::consts::PI / 180.0)
}

impl AnchorIndex {
    pub fn new(state: &WorldState) -> Self {
        let filed = |vc: usize| if vc < 4 { 0 } else { vc };
        let mut river_starts = Vec::with_capacity(state.rivers.len() + 1);
        river_starts.push(0u32);
        for rv in &state.rivers {
            river_starts.push(river_starts[river_starts.len() - 1] + filed(rv.coordinates.len() >> 1) as u32);
        }
        let river_lats = state.rivers.iter().flat_map(move |rv| {
            let vc = filed(rv.coordinates.len() >> 1);
            (0..vc).map(move |vi| rv.coordinates[vi * 2 + 1] as f64)
        });
        let mut ring_starts = Vec::with_capacity(state.landmass_polygons.len() + 1);
        ring_starts.push(0u32);
        for ring in &state.landmass_polygons {
            ring_starts.push(ring_starts[ring_starts.len() - 1] + ring.len() as u32);
        }
        let shore_lats = state.landmass_polygons.iter().flatten().map(|p| p[1]);
        let band = band_deg(state);
        Self {
            rivers: LatBands::build(river_lats, band),
            river_starts,
            shore: LatBands::build(shore_lats, band),
            ring_starts,
            found: RefCell::new(Vec::new()),
        }
    }

    /// `(river index, vertex index)` of every filed river vertex whose latitude may lie within
    /// `lat0..=lat1`, in the order of a scan over every river and vertex, passed to `visit`.
    pub fn river_vertices_near(&self, lat0: f64, lat1: f64, mut visit: impl FnMut(usize, usize)) {
        let mut found = self.found.borrow_mut();
        found.clear();
        self.rivers.extend_near(lat0, lat1, &mut found);
        found.sort_unstable();
        for &g in found.iter() {
            let river = self.river_starts.partition_point(|&s| s <= g) - 1;
            visit(river, (g - self.river_starts[river]) as usize);
        }
    }

    /// `(ring index, point index)` of every shoreline point whose latitude may lie within
    /// `lat0..=lat1`, in the order of a scan over every ring and point, passed to `visit`.
    pub fn shore_points_near(&self, lat0: f64, lat1: f64, mut visit: impl FnMut(usize, usize)) {
        let mut found = self.found.borrow_mut();
        found.clear();
        self.shore.extend_near(lat0, lat1, &mut found);
        found.sort_unstable();
        for &g in found.iter() {
            let ring = self.ring_starts.partition_point(|&s| s <= g) - 1;
            visit(ring, (g - self.ring_starts[ring]) as usize);
        }
    }
}
