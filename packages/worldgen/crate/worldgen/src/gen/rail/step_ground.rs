//! Port of packages/generator/src/rail/step-ground.ts.
//!
//! The ground under a rail step: its profile, what it costs, and whether a drawn segment keeps to it.

use super::half_edge_metrics::HalfEdgeGround;
use super::plan_memo::{PairProfiles, EARTHWORKS_METERS, GROUND_PROFILE_OPTS};
use super::rules::RAILWAY_ENGINEERING_RULES;
use crate::core::{Biome, WorldState, BIOMES};
use crate::gen::det_geo::{haversine_meters, mercator_normalized_to_lon_lat};
use crate::gen::rail_economics::{stage1_grade_penalty, tunnel_cap_meters, tunnel_cost_factor, RAIL_ECONOMICS};
use crate::gen::rail_ground::{ground_profile_of_piece, GroundProfile};
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};
use fmg_js::{max, min};
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::LazyLock;

/// `groundProfileOfCellPair(state, cache, from, to)` (returns a copy of the kept profile).
pub fn ground_profile_of_cell_pair(tg: &TerrainGround, state: &WorldState, cache: &mut PairProfiles, from: u32, to: u32) -> GroundProfile {
    let mesh = &state.mesh;
    let key = from as u64 * mesh.cell_count as u64 + to as u64;
    if let Some(p) = cache.get(&key) {
        return p.clone();
    }
    let p = ground_profile_of_piece(
        tg,
        state,
        mesh.cell_lon[from as usize] as f64,
        mesh.cell_lat[from as usize] as f64,
        mesh.cell_lon[to as usize] as f64,
        mesh.cell_lat[to as usize] as f64,
        &GROUND_PROFILE_OPTS,
    );
    cache.insert(key, p.clone());
    p
}

/// Whether a drawn piece keeps to the ground between its ends (see the TS doc comment).
pub fn segment_keeps_to_ground(tg: &TerrainGround, ax: f64, ay: f64, bx: f64, by: f64, state: &WorldState) -> bool {
    let [lon0, lat0] = mercator_normalized_to_lon_lat(ax, ay);
    let [lon1, lat1] = mercator_normalized_to_lon_lat(bx, by);
    let mut sampler = ground_sampler(tg, state);
    let h0 = max(0.0, sampler.sample(lon0, lat0));
    let h1 = max(0.0, sampler.sample(lon1, lat1));
    let hi = max(h0, h1) + EARTHWORKS_METERS;
    let lo = min(h0, h1) - EARTHWORKS_METERS;
    let run_all = haversine_meters(lon0, lat0, lon1, lat1, state.meta.planet_radius_meters);
    let steps_f = max(2.0, (run_all / 1000.0).ceil());
    let steps = steps_f as usize;
    let mut h: Vec<f64> = Vec::with_capacity(steps + 1);
    h.push(h0);
    for s in 1..steps {
        let t = s as f64 / steps_f;
        let [lon, lat] = mercator_normalized_to_lon_lat(ax + (bx - ax) * t, ay + (by - ay) * t);
        let hs = max(0.0, sampler.sample(lon, lat));
        if hs > hi || hs < lo {
            return false;
        }
        h.push(hs);
    }
    h.push(h1);
    // Nor may it climb faster than track can.
    for i in 0..steps {
        for j in i + 1..=steps {
            let run = (run_all * (j - i) as f64) / steps_f;
            if run < 2000.0 && !(i == 0 && j == steps) {
                continue;
            }
            if max(0.0, (h[j] - h[i]).abs() - 2.0 * EARTHWORKS_METERS) / max(1.0, run) > RAILWAY_ENGINEERING_RULES.ruling_gradient {
                return false;
            }
        }
    }
    true
}

/// `segmentsProperlyCross2D`.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn segments_properly_cross_2d(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    let min_abx = if ax < bx { ax } else { bx };
    let max_abx = if ax > bx { ax } else { bx };
    let min_cdx = if cx < dx { cx } else { dx };
    let max_cdx = if cx > dx { cx } else { dx };
    if max_abx < min_cdx || max_cdx < min_abx {
        return false;
    }

    let min_aby = if ay < by { ay } else { by };
    let max_aby = if ay > by { ay } else { by };
    let min_cdy = if cy < dy { cy } else { dy };
    let max_cdy = if cy > dy { cy } else { dy };
    if max_aby < min_cdy || max_cdy < min_aby {
        return false;
    }

    // Ends count as shared when they agree to within the Float32 rounding of a stored coordinate.
    let eps = 1e-7;
    if ((ax - cx).abs() < eps && (ay - cy).abs() < eps)
        || ((ax - dx).abs() < eps && (ay - dy).abs() < eps)
        || ((bx - cx).abs() < eps && (by - cy).abs() < eps)
        || ((bx - dx).abs() < eps && (by - dy).abs() < eps)
    {
        return false;
    }

    let d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    let d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    if (d1 >= -1e-13 && d2 >= -1e-13) || (d1 <= 1e-13 && d2 <= 1e-13) {
        return false;
    }

    let d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
    let d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    if (d3 >= -1e-13 && d4 >= -1e-13) || (d3 <= 1e-13 && d4 <= 1e-13) {
        return false;
    }

    true
}

/// `HalfEdgeMetrics`: the per-half-edge figures the planner prices steps with, filled as asked for
/// (`ensure`, in half_edge_metrics.rs). Float32Array fields are `Vec<f32>` (stores are `as f32`).
pub struct HalfEdgeMetrics<'a> {
    pub(crate) state: &'a WorldState,
    pub(crate) tg: &'a TerrainGround,
    pub(crate) river_threshold: f64,
    /// `barred.has(he)` as a flag per half-edge.
    pub(crate) barred: Vec<u8>,
    /// `kept` (memo.ground) when given; otherwise a ground of its own that only holds the profiles.
    pub(crate) ground: Rc<RefCell<HalfEdgeGround>>,
    pub(crate) has_kept: bool,
    pub(crate) filled: Vec<u8>,
    pub origin: Rc<Vec<u32>>,
    /// Filled for a half-edge the first time `ensure` is asked for it: read the other arrays only after `ensure`.
    pub valid_dry: Vec<u8>,
    pub dist_meters: Vec<f32>,
    pub static_multiplier: Vec<f32>,
    /// The steepest sustained grade of the ground along the step.
    pub raw_slope: Vec<f32>,
    /// 1 where the ground's sustained grade along the step is over the ruling gradient.
    pub steep: Vec<u8>,
    pub climb_meters: Vec<f32>,
    pub highest_meters: Vec<f32>,
    pub tunnel_meters: Vec<f32>,
    /// Cached hydrographic indices fetched once per plan (zero per-half-edge stamp overhead).
    pub river_idx: std::sync::Arc<RiverCrossingIndex>,
    pub lake_idx: std::sync::Arc<LakePolygonIndex>,
    /// `onFill`: called once for each buildable half-edge as it is filled (the planner's tunnel rules).
    pub on_fill: Option<TunnelOnFill>,
}

impl HalfEdgeMetrics<'_> {
    /// `tunnelRules.now` of the plan that set `on_fill` (None when the world builds no tunnels).
    #[inline]
    pub fn tunnel(&self) -> Option<&TunnelRules> {
        self.on_fill.as_ref().map(|f| &f.rules)
    }
}

/// Tunnelling, per half-edge, for a world with `railTunnels` on.
#[derive(Clone, Debug)]
pub struct TunnelRules {
    /// Metres of the step that run underground (0 unless the step is steep).
    pub meters: Vec<f32>,
    /// Longest single tunnel allowed where the step lies.
    pub cap_meters: Vec<f32>,
    /// Cost of a metre of that tunnel, in metres of level line.
    pub cost_per_meter: Vec<f32>,
    /// Grade the track holds on a tunnelled step.
    pub grade: f64,
}

/// The closure planWorld sets as `heMetrics.onFill` (with the `tunnelRules.now` it fills), as data:
/// what it captured (the tunnelling polities, the maturity, the river threshold).
#[derive(Clone, Debug)]
pub struct TunnelOnFill {
    pub rules: TunnelRules,
    pub tunneller_polities: FxHashSet<u32>,
    pub rail_maturity: f64,
    pub river_threshold: f64,
    /// planWorld's `tunnellerHalfEdge` (written, never read in the TS).
    pub tunneller_half_edge: Vec<u8>,
}

impl TunnelOnFill {
    /// planWorld's `tunnelRules.now = {...}` (all zero, `total` half-edges) with its onFill captures.
    pub fn new(total: usize, tunnel_grade: f64, tunneller_polities: FxHashSet<u32>, rail_maturity: f64, river_threshold: f64) -> Self {
        TunnelOnFill {
            rules: TunnelRules { meters: vec![0.0; total], cap_meters: vec![0.0; total], cost_per_meter: vec![0.0; total], grade: tunnel_grade },
            tunneller_polities,
            rail_maturity,
            river_threshold,
            tunneller_half_edge: vec![0; total],
        }
    }

    /// planWorld's `groundFactor(u, v)`: ground a tunnel is driven through: 1 sound rock, 2 wet, 3 water-bearing.
    pub fn ground_factor(&self, state: &WorldState, u: u32, v: u32) -> f64 {
        let cells = &state.cells;
        let (u, v) = (u as usize, v as usize);
        if cells.runoff_flux[u] as f64 > self.river_threshold || cells.runoff_flux[v] as f64 > self.river_threshold {
            return 3.0;
        }
        if cells.precip_mm[u] as f64 > RAIL_ECONOMICS.wet_ground_precip_mm || cells.precip_mm[v] as f64 > RAIL_ECONOMICS.wet_ground_precip_mm {
            2.0
        } else {
            1.0
        }
    }

    /// The body of the onFill closure for half-edge `he` from `u` (its origin); `steep` and
    /// `tunnel_meters` are the metrics' values for it.
    pub fn fill(&mut self, state: &WorldState, he: u32, u: u32, steep: u8, tunnel_meters: f32) {
        if steep != 1 {
            return;
        }
        let v = state.mesh.cell_neighbor_ids[he as usize];
        let polity = &state.cells.polity_id;
        let tunneller = self.tunneller_polities.contains(&(polity[u as usize] as u32)) || self.tunneller_polities.contains(&(polity[v as usize] as u32));
        let h = he as usize;
        self.rules.meters[h] = tunnel_meters;
        self.rules.cap_meters[h] = (tunnel_cap_meters(self.rail_maturity, tunneller) * (1.0 + RAIL_ECONOMICS.tunnel_cap_tolerance)) as f32;
        if tunneller {
            self.tunneller_half_edge[h] = 1;
        }
        self.rules.cost_per_meter[h] = tunnel_cost_factor(self.ground_factor(state, u, v), tunneller) as f32;
    }
}

/// No track is laid where the ground along a step rises above this, m.
pub const RAIL_HEIGHT_CUTOFF_METERS: f64 = 2800.0;

/// How much dearer track is where the highest ground along a step stands this high.
#[inline]
pub fn elevation_penalty_of(raw_elev: f64) -> f64 {
    let r = &RAILWAY_ENGINEERING_RULES;
    if raw_elev <= 500.0 {
        1.0
    } else if raw_elev <= 1150.0 {
        1.0 + ((raw_elev - 500.0) / 205.0).powf(2.2)
    } else if raw_elev <= r.max_pass_elev_meters {
        9.5 + ((raw_elev - 1150.0) / 88.0).powf(2.45)
    } else if raw_elev <= r.max_base_tunnel_elev_meters {
        // Single-cell narrow base-tunnel saddle (consecutive >1650m cells are forbidden in Pass 1!)
        145.0 + ((raw_elev - r.max_pass_elev_meters) / 75.0).powf(2.5)
    } else {
        420.0 + ((raw_elev - r.max_base_tunnel_elev_meters) / 70.0).powf(2.6)
    }
}

static ALPINE_BIOME_IDX: LazyLock<i32> = LazyLock::new(|| BIOMES.iter().position(|b| *b == Biome::Alpine).map_or(-1, |i| i as i32));

/// `stepStaticMultiplier(state, u, v, riverThreshold, elevPenalty, vInRiver)`.
#[inline]
pub fn step_static_multiplier(
    state: &WorldState,
    u: u32,
    v: u32,
    river_threshold: f64,
    elev_penalty: f64,
    v_in_river: bool,
) -> f64 {
    let cells = &state.cells;
    let alpine = *ALPINE_BIOME_IDX;
    let alpine_penalty = if cells.biome_id[u as usize] as i32 == alpine || cells.biome_id[v as usize] as i32 == alpine { 4.2 } else { 1.0 };
    let flux_v = cells.runoff_flux[v as usize] as f64;
    // Only grant a mild valley-flank bonus on DRY cells — never pull tracks onto river channels!
    let valley_bonus = if !v_in_river && flux_v > 3.0 && flux_v <= river_threshold { 0.88 } else { 1.0 };
    let bridge_penalty = if flux_v > river_threshold || v_in_river { 1.55 } else { 1.0 };
    elev_penalty * alpine_penalty * valley_bonus * bridge_penalty * RAILWAY_ENGINEERING_RULES.political_border_penalty
}

/// `halfEdgeProfiles` (one map per world in the TS WeakMap): ground profiles of steps by
/// `min(u,v) * cellCount + max(u,v)`. Lives in `HalfEdgeGround::profiles`; `forgetRailGround` is
/// dropping it.
pub type HalfEdgeProfiles = FxHashMap<u64, GroundProfile>;

/// `railGroundCostOfLine(state, pts, pieceMeters = 10_000)`: the planner's price on the ground of
/// the line through `pts` (lon, lat pairs), metres of level line.
pub fn rail_ground_cost_of_line(tg: &TerrainGround, state: &WorldState, pts: &[f64], piece_meters: f64) -> f64 {
    let r = state.meta.planet_radius_meters;
    let n = pts.len() / 2;
    let mut along: Vec<f64> = Vec::with_capacity(n.max(1));
    along.push(0.0);
    for k in 1..n {
        let prev = along[k - 1];
        along.push(prev + haversine_meters(pts[2 * k - 2], pts[2 * k - 1], pts[2 * k], pts[2 * k + 1], r));
    }
    // `along[n - 1]` (undefined -> NaN for an empty line).
    let total = if n >= 1 { along[n - 1] } else { f64::NAN };
    let at = |d: f64| -> [f64; 2] {
        let mut k = 1usize;
        while k + 1 < n && along[k] < d {
            k += 1;
        }
        // With fewer than two points the TS reads past the ends: NaN.
        let ak = along.get(k).copied().unwrap_or(f64::NAN);
        let ak1 = along.get(k - 1).copied().unwrap_or(f64::NAN);
        let t = if ak > ak1 { (d - ak1) / (ak - ak1) } else { 0.0 };
        let p = |i: usize| pts.get(i).copied().unwrap_or(f64::NAN);
        [p(2 * k - 2) + (p(2 * k) - p(2 * k - 2)) * t, p(2 * k - 1) + (p(2 * k + 1) - p(2 * k - 1)) * t]
    };
    let pieces = max(1.0, fmg_js::round(total / piece_meters));
    let mut cost = 0.0;
    let mut prev = at(0.0);
    let mut i = 1.0;
    while i <= pieces {
        let next = at((total * i) / pieces);
        let p = ground_profile_of_piece(tg, state, prev[0], prev[1], next[0], next[1], &GROUND_PROFILE_OPTS);
        if p.sustained_grade > RAILWAY_ENGINEERING_RULES.ruling_gradient {
            return f64::INFINITY;
        }
        cost += p.length_meters
            * elevation_penalty_of(p.highest_meters)
            * stage1_grade_penalty(p.sustained_grade, RAILWAY_ENGINEERING_RULES.steep_grade_onset)
            + p.climb_meters * RAILWAY_ENGINEERING_RULES.climb_cost_meters_per_meter;
        prev = next;
        i += 1.0;
    }
    cost
}
