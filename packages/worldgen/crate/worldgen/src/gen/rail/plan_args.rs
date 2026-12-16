//! The arguments of a plan, as its parts take them.
//!
//! What the caller keeps between plans (the barred steps, the spurs dropped, the memo, the lay
//! caches, the sets the replan changes) is moved into the arguments for the plan and moved back
//! out by `plan_engineered_rail_routes` when the plan ends (see plan.rs).

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail::lay_layers::LaidGround;
use crate::gen::rail::plan_memo::{PairProfiles, RailPlanMemo};
use crate::gen::rail::rules::SpurStep;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;

/// The arguments of one plan.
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
    /// The spurs the plan drops (moved in for the plan, moved back out at the end).
    pub spur_steps: Vec<SpurStep>,
    pub spur_exempt: JsSet<u32>,
    pub pair_profiles: PairProfiles,
    /// Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them.
    pub no_home_seats: JsSet<u32>,
    /// Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass.
    pub seats_first: JsSet<u32>,
    /// What seats' second-pass lines and moved branches are barred from.
    pub late_banned: rustc_hash::FxHashSet<crate::gen::rail::replan_state::LateBan>,
    /// `(end, station)`: ends run on to a station they stopped short of.
    pub run_on_first: JsSet<(u32, u32)>,
    /// Ends `(a, b)` (a < b) of main or bulk lines not laid again.
    pub crowding_lines: JsSet<(u32, u32)>,
    pub memo: RailPlanMemo<'a>,
    /// The world's terrain-ground cache, shared by every part.
    pub ground: &'a TerrainGround,
    /// The world's lay caches (chords and dry ground).
    pub laid_ground: LaidGround,
}
