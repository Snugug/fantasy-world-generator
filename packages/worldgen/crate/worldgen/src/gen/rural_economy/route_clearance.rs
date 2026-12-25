//! Route & junction clearance index for countryside `RuralSite` placement so no rural core
//! (`Watermill`, `Saltworks`, `TanneryDyeworks`, `Farmstead`, etc.) is bisected by a passing
//! highway, railway, or 3-way road junction.

use super::river_bank_snapper::ReachBoxes;
use crate::core::{LandRouteSurface, Route, RouteMedium, RuralSiteKind, WorldState};
use crate::gen::polities::rendered_dry_land::{is_on_rendered_dry_land, near_any_waterfall};
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use rustc_hash::FxHashMap;
use std::cell::OnceCell;
use std::f64::consts::PI;

const GRID_RES: usize = 128;
const DEG_TO_RAD: f64 = PI / 180.0;

#[derive(Clone, Copy)]
struct RouteSeg {
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    half_w_m: f64,
}

pub struct RouteClearanceIndex {
    min_lon: f64,
    min_lat: f64,
    inv_dx: f64,
    inv_dy: f64,
    m_per_deg_lat: f64,
    segs: Vec<RouteSeg>,
    buckets: Vec<Vec<usize>>,
    junctions: Vec<[f64; 2]>,
    junc_buckets: Vec<Vec<usize>>,
    /// Stretch boxes of the world's river centerlines, built on the first river-bank snap.
    reach_boxes: OnceCell<ReachBoxes>,
}

/// Minimum center-to-road-edge clearance radius protecting each site kind's primary compound.
pub fn compound_clear_m(kind: RuralSiteKind) -> f64 {
    match kind {
        RuralSiteKind::Saltworks => 145.0,
        RuralSiteKind::Mine | RuralSiteKind::Quarry => 130.0,
        RuralSiteKind::Smelter | RuralSiteKind::KilnWorks => 120.0,
        RuralSiteKind::LoggingCamp | RuralSiteKind::BreweryWinery => 115.0,
        RuralSiteKind::TanneryDyeworks => 112.0,
        RuralSiteKind::Watermill | RuralSiteKind::Windmill => 105.0,
        RuralSiteKind::Farmstead | RuralSiteKind::OrchardEstate | RuralSiteKind::PastoralRanch => 95.0,
    }
}

impl RouteClearanceIndex {
    pub fn new(state: &WorldState) -> Self {
        let b = &state.meta.bounds;
        let span_x = (b.max_lon - b.min_lon).max(1e-4);
        let span_y = (b.max_lat - b.min_lat).max(1e-4);
        let mut index = Self {
            min_lon: b.min_lon,
            min_lat: b.min_lat,
            inv_dx: GRID_RES as f64 / span_x,
            inv_dy: GRID_RES as f64 / span_y,
            m_per_deg_lat: state.meta.planet_radius_meters * DEG_TO_RAD,
            segs: Vec::new(),
            buckets: vec![Vec::new(); GRID_RES * GRID_RES],
            junctions: Vec::new(),
            junc_buckets: vec![Vec::new(); GRID_RES * GRID_RES],
            reach_boxes: OnceCell::new(),
        };
        let mut node_deg: FxHashMap<(i32, i32), (u16, f64, f64)> = FxHashMap::default();

        for rt in &state.routes {
            if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
                continue;
            }
            if rt.to_rural_site_id.is_some() {
                continue;
            }
            index.add_route(rt, &mut node_deg);
        }

        for (_, (deg, x, y)) in node_deg {
            if deg >= 3 {
                index.add_junction(x, y);
            }
        }
        index
    }

    /// The stretch boxes of `state`'s river centerlines (the world this index was built for).
    pub(super) fn reach_boxes(&self, state: &WorldState) -> &ReachBoxes {
        self.reach_boxes.get_or_init(|| ReachBoxes::of(state))
    }

    /// Indexes a trunk road or railway: its segments into the grid, its vertices into `node_deg`
    /// (an end counts 1, a through vertex 2).
    fn add_route(&mut self, rt: &Route, node_deg: &mut FxHashMap<(i32, i32), (u16, f64, f64)>) {
        let (min_lon, min_lat, inv_dx, inv_dy) = (self.min_lon, self.min_lat, self.inv_dx, self.inv_dy);
        let half_w_m = if rt.medium == RouteMedium::Rail {
            18.0
        } else if rt.surface == Some(LandRouteSurface::PavedRoad) {
            15.0
        } else if rt.surface == Some(LandRouteSurface::UnpavedRoad) {
            11.0
        } else {
            9.0
        };
        let coords = &rt.coordinates;
        let n = coords.len() >> 1;
        if n < 2 {
            return;
        }
        for i in 0..n {
            let x = coords[i * 2] as f64;
            let y = coords[i * 2 + 1] as f64;
            let key = ((x * 5000.0).round() as i32, (y * 5000.0).round() as i32);
            let deg_inc = if i == 0 || i + 1 == n { 1u16 } else { 2u16 };
            let e = node_deg.entry(key).or_insert((0, x, y));
            e.0 = e.0.saturating_add(deg_inc);
        }
        for i in 0..(n - 1) {
            let ax = coords[i * 2] as f64;
            let ay = coords[i * 2 + 1] as f64;
            let bx = coords[(i + 1) * 2] as f64;
            let by = coords[(i + 1) * 2 + 1] as f64;
            let idx = self.segs.len();
            self.segs.push(RouteSeg { ax, ay, bx, by, half_w_m });
            let gx0 = ((ax.min(bx) - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let gx1 = ((ax.max(bx) - min_lon) * inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let gy0 = ((ay.min(by) - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            let gy1 = ((ay.max(by) - min_lat) * inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
            for gy in gy0..=gy1 {
                for gx in gx0..=gx1 {
                    self.buckets[gy * GRID_RES + gx].push(idx);
                }
            }
        }
    }

    /// Indexes a vertex where three or more route ends meet.
    fn add_junction(&mut self, x: f64, y: f64) {
        let ji = self.junctions.len();
        self.junctions.push([x, y]);
        let gx = ((x - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy = ((y - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        self.junc_buckets[gy * GRID_RES + gx].push(ji);
    }

    fn grid_range(&self, lon: f64, lat: f64, pad_m: f64) -> (usize, usize, usize, usize) {
        let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
        let d_lat = pad_m / self.m_per_deg_lat;
        let d_lon = pad_m / (self.m_per_deg_lat * cos_lat);
        let gx0 = (((lon - d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = (((lon + d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = (((lat - d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = (((lat + d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        (gx0, gx1, gy0, gy1)
    }

    /// Returns `(min_edge_dist_m, nearest_seg_unit_tangent_meters)` within `search_m`.
    pub fn nearest_route_edge(&self, lon: f64, lat: f64, search_m: f64) -> (f64, Option<[f64; 2]>) {
        if self.segs.is_empty() {
            return (f64::INFINITY, None);
        }
        let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;
        let (gx0, gx1, gy0, gy1) = self.grid_range(lon, lat, search_m + 25.0);
        let mut best_d = f64::INFINITY;
        let mut best_tan: Option<[f64; 2]> = None;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                for &si in &self.buckets[row + gx] {
                    let s = self.segs[si];
                    let abx = (s.bx - s.ax) * m_lon;
                    let aby = (s.by - s.ay) * m_lat;
                    let apx = (lon - s.ax) * m_lon;
                    let apy = (lat - s.ay) * m_lat;
                    let ab2 = abx * abx + aby * aby;
                    let t = if ab2 > 1e-6 { ((apx * abx + apy * aby) / ab2).clamp(0.0, 1.0) } else { 0.0 };
                    let dx = apx - abx * t;
                    let dy = apy - aby * t;
                    let d2 = dx * dx + dy * dy;
                    let limit = best_d + s.half_w_m;
                    if best_d.is_finite() && (limit <= 0.0 || d2 >= limit * limit) {
                        continue;
                    }
                    let d = d2.sqrt() - s.half_w_m;
                    if d < best_d {
                        best_d = d;
                        let l = ab2.sqrt().max(1e-6);
                        best_tan = Some([abx / l, aby / l]);
                    }
                }
            }
        }
        (best_d, best_tan)
    }

    /// True if `(lon, lat)` is clear of every passing trunk road/rail segment by `clear_m`
    /// and clear of every `>= 3`-way junction by `clear_m + 35 m`.
    pub fn is_clear_of_routes(&self, lon: f64, lat: f64, clear_m: f64) -> bool {
        let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;
        if !self.segs.is_empty() {
            let (gx0, gx1, gy0, gy1) = self.grid_range(lon, lat, clear_m + 40.0 + 25.0);
            for gy in gy0..=gy1 {
                let row = gy * GRID_RES;
                for gx in gx0..=gx1 {
                    for &si in &self.buckets[row + gx] {
                        let s = self.segs[si];
                        let limit = clear_m + s.half_w_m;
                        if limit <= 0.0 {
                            continue;
                        }
                        let abx = (s.bx - s.ax) * m_lon;
                        let aby = (s.by - s.ay) * m_lat;
                        let apx = (lon - s.ax) * m_lon;
                        let apy = (lat - s.ay) * m_lat;
                        let ab2 = abx * abx + aby * aby;
                        let t = if ab2 > 1e-6 { ((apx * abx + apy * aby) / ab2).clamp(0.0, 1.0) } else { 0.0 };
                        let dx = apx - abx * t;
                        let dy = apy - aby * t;
                        if dx * dx + dy * dy < limit * limit {
                            return false;
                        }
                    }
                }
            }
        }
        let j_clear = clear_m + 35.0;
        let (gx0, gx1, gy0, gy1) = self.grid_range(lon, lat, j_clear + 20.0);
        let j2 = j_clear * j_clear;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                for &ji in &self.junc_buckets[row + gx] {
                    let jp = self.junctions[ji];
                    let dx = (lon - jp[0]) * m_lon;
                    let dy = (lat - jp[1]) * m_lat;
                    if dx * dx + dy * dy < j2 {
                        return false;
                    }
                }
            }
        }
        true
    }

    /// Validates that a non-waterfront rural site sits on rendered dry land, away from rivers
    /// (`river_clear_m`), waterfalls, and highways (`clear_m`). If blocked, searches lateral
    /// setbacks perpendicular to the nearest road and dry concentric rings up to `480 m`.
    pub fn resolve_dry_and_road_clear(
        &self,
        state: &WorldState,
        lon: f64,
        lat: f64,
        clear_m: f64,
        river_clear_m: f64,
    ) -> Option<(f64, f64)> {
        let river_idx = get_river_crossing_index(state);
        let is_valid = |x: f64, y: f64| -> bool {
            if !is_on_rendered_dry_land(state, x, y) || near_any_waterfall(state, x, y, 220.0, self.m_per_deg_lat) {
                return false;
            }
            if river_clear_m > 0.0 && river_idx.query_river_water(x, y, river_clear_m, 8.0).is_some() {
                return false;
            }
            self.is_clear_of_routes(x, y, clear_m)
        };
        if is_valid(lon, lat) {
            return Some((lon, lat));
        }

        let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;

        // 1. Prefer clean perpendicular setback off the nearest passing road/rail corridor.
        let (_, opt_tan) = self.nearest_route_edge(lon, lat, clear_m + 180.0);
        if let Some([tx, ty]) = opt_tan {
            let nx = -ty;
            let ny = tx;
            for &dist in &[clear_m + 24.0, clear_m + 60.0, clear_m + 110.0, clear_m + 175.0, clear_m + 250.0] {
                for sgn in [1.0, -1.0] {
                    let cx = lon + (nx * dist * sgn) / m_lon;
                    let cy = lat + (ny * dist * sgn) / m_lat;
                    if is_valid(cx, cy) {
                        return Some((cx, cy));
                    }
                }
            }
        }

        // 2. Concentric 12-spoke dry search (escapes riverbanks, small coves, lakes, road junctions).
        for &rad in &[80.0, 145.0, 220.0, 310.0, 420.0, 560.0] {
            for k in 0..12 {
                let a = (k as f64 / 12.0) * PI * 2.0;
                let cx = lon + (a.cos() * rad) / m_lon;
                let cy = lat + (a.sin() * rad) / m_lat;
                if is_valid(cx, cy) {
                    return Some((cx, cy));
                }
            }
        }
        None
    }

    /// Unified spatial placement resolver for ALL 13 `RuralSiteKind`s:
    /// - `Watermill` / `TanneryDyeworks`: snaps to exact flowing riverbank (`+y` riverward, dry, road-clear)
    /// - `Saltworks`: snaps to ocean coast or `SaltwaterLake` (`+y` seaward/lakeward, dry, road-clear)
    /// - All other 10 kinds: ensures rendered dry land, river/waterfall clearance, and road/junction setback
    ///
    /// Always re-binds `cell_id` to the nearest dry Voronoi cell after snapping/offsetting!
    pub fn resolve_rural_site_coords(
        &self,
        state: &WorldState,
        kind: RuralSiteKind,
        lon: f64,
        lat: f64,
        hint_cell: u32,
    ) -> Option<super::snap_waterfront::ResolvedSiteCoords> {
        use super::snap_shoreline::{find_nearest_dry_cell, is_near_real_river, snap_saltworks_to_shoreline};
        use super::snap_waterfront::{snap_to_flowing_river_bank, ResolvedSiteCoords};
        let (lon, lat, waterfront_orient, on_river, on_coast) = match kind {
            RuralSiteKind::Watermill => {
                let s = snap_to_flowing_river_bank(state, self, lon, lat, 12_000.0, true)?;
                (s.lon, s.lat, Some(s.orientation_rad), true, Some(false))
            }
            RuralSiteKind::TanneryDyeworks => {
                let s = snap_to_flowing_river_bank(state, self, lon, lat, 12_000.0, false)?;
                (s.lon, s.lat, Some(s.orientation_rad), true, Some(false))
            }
            RuralSiteKind::Saltworks => {
                let s = snap_saltworks_to_shoreline(state, self, lon, lat, 14_000.0)?;
                (s.lon, s.lat, Some(s.orientation_rad), s.on_river, Some(s.on_coast))
            }
            _ => {
                let clear_m = compound_clear_m(kind);
                let (dx, dy) = self.resolve_dry_and_road_clear(state, lon, lat, clear_m, 70.0)?;
                let near_riv = is_near_real_river(state, dx, dy, 500.0);
                (dx, dy, None, near_riv, None)
            }
        };
        let cell = find_nearest_dry_cell(state, lon, lat, hint_cell);
        Some(ResolvedSiteCoords { cell, lon, lat, waterfront_orient, on_river, on_coast })
    }
}
