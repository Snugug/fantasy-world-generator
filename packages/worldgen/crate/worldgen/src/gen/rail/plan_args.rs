//! The arguments of a plan, as its parts take them.
//!
//! What the caller keeps between plans (the barred steps, the spurs dropped, the memo, the lay
//! caches, the sets the replan changes) is moved into the arguments for the plan, and
//! `plan_engineered_rail_routes` hands the arguments back when the plan ends (see replan_state.rs).

use crate::core::{Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail::lay_layers::LaidGround;
use crate::gen::rail::plan_memo::{PairProfiles, RailPlanMemo};
use crate::gen::rail::rules::SpurStep;
use crate::gen::terrain_ground::TerrainGround;
use rustc_hash::FxHashSet;
use std::collections::BTreeSet;

/// The arguments of one plan.
pub struct RailPlanArgs<'a> {
    pub state: &'a WorldState,
    pub ordered_settlements: &'a [&'a Settlement],
    pub river_threshold: f64,
    pub start_route_id: u32,
    pub existing_pinned_rail_routes: &'a [Route],
    pub water_port_ids: &'a FxHashSet<u32>,
    pub base_routes: &'a [Route],
    pub tech: &'a TransportTechParams,
    pub barred: FxHashSet<u32>,
    /// The spurs the plan drops (moved in for the plan, moved back out at the end).
    pub spur_steps: Vec<SpurStep>,
    pub spur_exempt: FxHashSet<u32>,
    pub pair_profiles: PairProfiles,
    /// Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them.
    pub no_home_seats: FxHashSet<u32>,
    /// Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass.
    pub seats_first: FxHashSet<u32>,
    /// What seats' second-pass lines and moved branches are barred from.
    pub late_banned: FxHashSet<crate::gen::rail::replan_state::LateBan>,
    /// `(end, station)`: ends run on to a station they stopped short of.
    pub run_on_first: BTreeSet<(u32, u32)>,
    /// Ends `(a, b)` (a < b) of main or bulk lines not laid again.
    pub crowding_lines: FxHashSet<(u32, u32)>,
    /// Every question the plan has asked of the five sets above, in order (see plan_bans.rs).
    pub asked: std::cell::RefCell<Vec<crate::gen::rail::plan_bans::BanAsk>>,
    /// What the last plan left to carry on from (see plan_resume.rs).
    pub resume: crate::gen::rail::plan_resume::PlanResume<'a>,
    pub memo: RailPlanMemo<'a>,
    /// The world's terrain-ground cache, shared by every part.
    pub ground: &'a TerrainGround,
    /// The world's lay caches (chords and dry ground).
    pub laid_ground: LaidGround,
}
