//! Port of packages/generator/src/rail/plan-args.ts.
//!
//! The arguments of `planEngineeredRailRoutes`, as its parts take them.
//!
//! The TS passes `spurSteps`, `pairProfiles` and `memo` by reference and mutates them; here they are
//! moved into the args for the plan (`std::mem::take`) and moved back out by
//! `plan_engineered_rail_routes` when the plan ends (see plan.rs). So are the sets the replan
//! mutates between plans (barred, spurExempt, noHomeSeats, seatsFirst, lateBanned, runOnFirst,
//! crowdingLines): they must not share the memo's lifetime.

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail::lay_layers::LaidGround;
use crate::gen::rail::plan_memo::{PairProfiles, RailPlanMemo};
use crate::gen::rail::rules::SpurStep;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;

/// `RailPlanArgs`.
pub struct RailPlanArgs<'a> {
    pub state: &'a WorldState,
    pub ordered_settlements: &'a [&'a Settlement],
    pub river_threshold: f64,
    pub start_route_id: u32,
    pub existing_pinned_rail_routes: &'a [Route],
    pub water_port_ids: &'a JsSet<u32>,
    pub base_routes: &'a [Route],
    pub tech: &'a TransportTechParams,
    pub barred: JsSet<u32>,
    /// Moved in for the plan (the TS mutates the caller's array); moved back out at the end.
    pub spur_steps: Vec<SpurStep>,
    pub spur_exempt: JsSet<u32>,
    /// Moved in for the plan; moved back out at the end.
    pub pair_profiles: PairProfiles,
    /// Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them.
    pub no_home_seats: JsSet<u32>,
    /// Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass.
    pub seats_first: JsSet<u32>,
    /// What seats' second-pass lines and moved branches are barred from.
    pub late_banned: rustc_hash::FxHashSet<crate::gen::rail::replan_state::LateBan>,
    /// `end>station` as `(end, station)`.
    pub run_on_first: JsSet<(u32, u32)>,
    /// `a:b` (station ids, a < b) as `(a, b)`.
    pub crowding_lines: JsSet<(u32, u32)>,
    /// Moved in for the plan; moved back out at the end.
    pub memo: RailPlanMemo<'a>,
    /// The world's one terrain-ground cache (A2): not a TS argument (a WeakMap there); shared by every part.
    pub ground: &'a TerrainGround,
    /// The world's one `LaidGround` (B: lay-rules chordCache + lay-layers DRY_CACHE): moved in for the plan, moved back out.
    pub laid_ground: LaidGround,
}
