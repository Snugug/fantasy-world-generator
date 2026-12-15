//! Port of packages/generator/src/rail/find-path-costs.ts.
//!
//! What one search prices its steps with: its scratch, the heuristic to its goals, and the cost of
//! a step with its turn.

use super::find_path_args::FindPathArgs;
use super::graph::PlanarRailGraphState;
use super::rules::{
    DEG_TO_RAD, NEW_ONLY_HEURISTIC_SCALE, NEW_TRACK_HEURISTIC_SCALE, RAILWAY_ENGINEERING_RULES, STATION_CURVE_REFERENCE_RAD,
};
use super::search_types::{grow_rail_search_scratch, RailSearchOptions, RailSearchScratch};
use super::step_ground::HalfEdgeMetrics;
use crate::core::MeshGraph;
use crate::gen::det_math::{det_cos, det_sin};
use crate::gen::min_heap::MinHeap;
use crate::gen::rail_economics::stage1_grade_penalty;
use fmg_js::math::hypot2;
use fmg_js::JsMap;
use rustc_hash::FxHashSet;

/// `findPathOptions(args)`: what the search was asked (the options it reads throughout).
#[derive(Clone, Copy)]
pub struct FindPathOptions<'o> {
    pub goals: Option<&'o JsMap<u32, f64>>,
    pub corridor: Option<&'o [u8]>,
    pub area: Option<&'o [u8]>,
}

/// `findPathOptions(args)`.
pub fn find_path_options<'o>(opts: &RailSearchOptions<'o>) -> FindPathOptions<'o> {
    FindPathOptions { goals: opts.goals, corridor: opts.corridor, area: opts.area }
}

/// `findPathCosts(args, optionsPart)`'s results: the search's constants and its pricing.
/// The scratch arrays stay in the `RailSearchScratch` the search was given (or made).
pub struct FindPathCosts {
    pub allow_emergency_divide: bool,
    pub total_half_edges: usize,
    /// `targets` (`[...via, goalCell]`, empty with goals); `target_index` is its lookup.
    pub targets: Vec<u32>,
    pub target_count: usize,
    pub gen: u32,
    pub max_valid_code: u8,
    pub open: MinHeap,
    cos_goal_lat: f64,
    heuristic_deg_to_meters: f64,
    beyond_target: Vec<f64>,
    heuristic_scale: f64,
    has_goals: bool,
    goal_cells: Vec<u32>,
    end_ring: FxHashSet<u32>,
    use_tunnel: bool,
    start_cell: u32,
    goal_cell: u32,
}

/// `findPathCosts(args, optionsPart)`: grows and advances `scratch` (the search's
/// `opts.scratch ?? createRailSearchScratch(total)`).
pub fn find_path_costs(
    args: &FindPathArgs,
    options_part: &FindPathOptions,
    opts: &RailSearchOptions,
    rail_state: &PlanarRailGraphState,
    scratch: &mut RailSearchScratch,
) -> FindPathCosts {
    let state = args.state;
    let mesh = &state.mesh;
    let goals = options_part.goals;
    let corridor = options_part.corridor;
    let allow_emergency_divide = opts.allow_emergency_divide == Some(true);
    // A search state is a half-edge and how many of the line's calls lie behind it.
    let total_half_edges = mesh.cell_neighbor_ids.len();
    let targets: Vec<u32> = if goals.is_some() {
        Vec::new()
    } else {
        let mut t: Vec<u32> = opts.via.map(|v| v.to_vec()).unwrap_or_default();
        t.push(args.goal_cell);
        t
    };
    let target_count = targets.len();
    grow_rail_search_scratch(scratch, total_half_edges * (target_count + 1));
    scratch.gen = scratch.gen.wrapping_add(1);
    let gen = scratch.gen;
    let max_valid_code = if args.relaxed_turn_pass && allow_emergency_divide { 2 } else { 1 };
    let cos_goal_lat = det_cos(mesh.cell_lat[(if goals.is_some() { args.start_cell } else { args.goal_cell }) as usize] as f64 * DEG_TO_RAD);
    let heuristic_deg_to_meters = DEG_TO_RAD * state.meta.planet_radius_meters * 0.94;
    let mut beyond_target = vec![0.0f64; target_count];
    if target_count >= 2 {
        for i in (0..=target_count - 2).rev() {
            beyond_target[i] = beyond_target[i + 1] + degrees_between(mesh, cos_goal_lat, targets[i], targets[i + 1]);
        }
    }
    let heuristic_scale = if opts.new_only == Some(true) {
        NEW_ONLY_HEURISTIC_SCALE
    } else if corridor.is_some() {
        NEW_TRACK_HEURISTIC_SCALE
    } else if !rail_state.edges.is_empty() {
        RAILWAY_ENGINEERING_RULES.shared_track_cost_multiplier
    } else {
        0.62
    };
    let goal_cells: Vec<u32> = goals.map(|g| g.keys().copied().collect()).unwrap_or_default();
    let mut end_ring: FxHashSet<u32> = rail_state.ring_of(args.start_cell).iter().copied().collect();
    for &c in &targets {
        for &r in rail_state.ring_of(c).iter() {
            end_ring.insert(r);
        }
    }
    FindPathCosts {
        allow_emergency_divide,
        total_half_edges,
        targets,
        target_count,
        gen,
        max_valid_code,
        open: MinHeap::new(),
        cos_goal_lat,
        heuristic_deg_to_meters,
        beyond_target,
        heuristic_scale,
        has_goals: goals.is_some(),
        goal_cells,
        end_ring,
        use_tunnel: opts.tunnel,
        start_cell: args.start_cell,
        goal_cell: args.goal_cell,
    }
}

#[inline]
fn degrees_between(mesh: &MeshGraph, cos_goal_lat: f64, a: u32, b: u32) -> f64 {
    hypot2(
        (mesh.cell_lon[a as usize] as f64 - mesh.cell_lon[b as usize] as f64) * cos_goal_lat,
        mesh.cell_lat[a as usize] as f64 - mesh.cell_lat[b as usize] as f64,
    )
}

impl FindPathCosts {
    /// `targetIndex.get(c)`: the index the TS Map holds (the last of equal cells, as `forEach` + `set` leaves it).
    #[inline]
    pub fn target_index(&self, c: u32) -> Option<usize> {
        self.targets.iter().rposition(|&t| t == c)
    }

    /// `heuristic(cell, behind)`.
    #[inline]
    pub fn heuristic(&self, mesh: &MeshGraph, cell: u32, behind: usize) -> f64 {
        if self.has_goals {
            self.goal_heuristic(mesh, cell)
        } else if behind >= self.target_count {
            0.0
        } else {
            (degrees_between(mesh, self.cos_goal_lat, cell, self.targets[behind]) + self.beyond_target[behind])
                * self.heuristic_deg_to_meters
                * self.heuristic_scale
        }
    }

    fn goal_heuristic(&self, mesh: &MeshGraph, cell: u32) -> f64 {
        let mut best = f64::INFINITY;
        let lon = mesh.cell_lon[cell as usize] as f64;
        let lat = mesh.cell_lat[cell as usize] as f64;
        for &g in &self.goal_cells {
            let dx = (lon - mesh.cell_lon[g as usize] as f64) * self.cos_goal_lat;
            let dy = lat - mesh.cell_lat[g as usize] as f64;
            let d = dx * dx + dy * dy;
            if d < best {
                best = d;
            }
        }
        best.sqrt() * self.heuristic_deg_to_meters * NEW_TRACK_HEURISTIC_SCALE
    }

    #[inline]
    fn near_station(&self, rail_state: &PlanarRailGraphState, c: u32) -> bool {
        rail_state.station_ring[c as usize] == 1 || self.end_ring.contains(&c)
    }

    /// `computeStepCost(he, u, v, turnAngleRad, atStation = false)`.
    #[allow(clippy::too_many_arguments)]
    pub fn compute_step_cost(
        &self,
        he_metrics: &HalfEdgeMetrics,
        rail_state: &PlanarRailGraphState,
        settlement_cells: &FxHashSet<u32>,
        he: u32,
        u: u32,
        v: u32,
        turn_angle_rad: f64,
        at_station: bool,
    ) -> f64 {
        let r = &RAILWAY_ENGINEERING_RULES;
        let h = he as usize;
        let tunnel = if self.use_tunnel { he_metrics.tunnel() } else { None };
        let dist = he_metrics.dist_meters[h] as f64;
        // A tunnelled step holds the tunnel grade; the tunnel takes the rest of the height.
        let tunnelled = he_metrics.steep[h] == 1 && tunnel.is_some() && rail_state.built_half_edge[h] != 1;
        let comp_slope = match tunnel {
            Some(t) if tunnelled => t.grade,
            _ => he_metrics.raw_slope[h] as f64 * (1.0 + r.curve_grade_compensation_factor * det_sin(turn_angle_rad * 0.5)),
        };

        let is_shared_edge = rail_state.built_half_edge[h] == 1;
        if is_shared_edge {
            // Track, bridges, and earthworks are already built: pay operational haulage cost only.
            return dist * (1.0 + comp_slope * 4.5) * r.shared_track_cost_multiplier;
        }
        let grade_penalty = stage1_grade_penalty(comp_slope, r.steep_grade_onset);

        let curve_penalty = if turn_angle_rad > 0.0 {
            let x = turn_angle_rad / (if at_station { STATION_CURVE_REFERENCE_RAD } else { std::f64::consts::PI / 3.0 });
            1.0 + 2.5 * (x * x * x.sqrt())
                + (if turn_angle_rad > r.max_running_deflection_deg * DEG_TO_RAD { 9.0 } else { 0.0 })
        } else {
            1.0
        };

        let u_node = rail_state.has_node(u);
        let v_node = rail_state.has_node(v);
        let mut corridor_factor = 1.0;
        if u_node && v_node {
            corridor_factor = 55.0;
        } else if self.near_station(rail_state, u) && self.near_station(rail_state, v) {
            corridor_factor = 1.0;
        } else if (!v_node && rail_state.near_rail_node_count[v as usize] >= 2)
            || (!u_node && rail_state.near_rail_node_count[u as usize] >= 2)
            || (rail_state.near_rail_cell[u as usize] == 1 && rail_state.near_rail_cell[v as usize] == 1 && !u_node && !v_node)
        {
            corridor_factor = r.parallel_corridor_penalty;
        } else if u != self.start_cell
            && v != self.goal_cell
            && !u_node
            && !v_node
            && (rail_state.rail_ring_dist[u as usize] <= 2 || rail_state.rail_ring_dist[v as usize] <= 2)
        {
            // 2-ring anti-parallel buffer.
            corridor_factor = 11.5;
        }

        let through_station = (settlement_cells.contains(&v) && self.target_index(v).is_none())
            || (settlement_cells.contains(&u) && u != self.start_cell && self.target_index(u).is_none());
        let station_snap = if through_station { 0.52 } else { 1.0 };
        let (under, climb, cost_per_meter) = match tunnel {
            Some(t) if tunnelled => (t.meters[h] as f64, t.grade * dist * r.climb_cost_meters_per_meter, t.cost_per_meter[h] as f64),
            _ => (0.0, he_metrics.climb_meters[h] as f64 * r.climb_cost_meters_per_meter, 0.0),
        };
        ((dist - under) * he_metrics.static_multiplier[h] as f64 * grade_penalty * curve_penalty + under * cost_per_meter + climb)
            * corridor_factor
            * station_snap
    }
}
