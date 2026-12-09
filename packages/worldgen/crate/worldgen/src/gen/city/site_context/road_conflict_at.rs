//! Port of packages/generator/src/city/site-context/road-conflict-at.ts.

use super::build_city_site_context_args::SiteBuild;
use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::gen::city::geom_helpers::Pt;
use fmg_js::math;

// Existing regional road corridors (city radial spokes from center to each external gate, regional
// approaches outside the hand-off circle, and the main harbor avenue). Real railways sited stations
// beside existing highways rather than dropping headhouses onto them or grazing them at shallow
// angles. Tiered preference: clear of ALL incoming routes (including trails) first; if constrained,
// clear of paved & unpaved roads (allowing a trail to yield); last resort, keep dry land & dock
// branch invariants intact.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SitingRoadSeg {
    pub a: Pt,
    pub b: Pt,
    pub pad: f64,
    pub is_trail: bool,
}

impl SiteBuild<'_> {
    /// Part of `buildCitySiteContext`: the block at `corridor`, `rux`, `ruy`, `snx`, `sny`, `toCenterDot` and what goes with them.
    pub(crate) fn city_site_context_road_conflict_at(&mut self) {
        self.city_site_context_road_conflict_at_site_hub();
        let (lay, hub0) = {
            let mut st = RoadConflictAtState::city_site_context_road_conflict_at_layout_at(self);
            let first = st.layout_at(st.hub0, false);
            let found = st.city_site_context_road_conflict_at_road_conflict_at(&first);
            (st.city_site_context_road_conflict_at_part3(first, found), st.hub0)
        };
        let mut lay = lay;
        lay.moved_m = Some(math::hypot2(lay.hub[0] - hub0[0], lay.hub[1] - hub0[1]));
        let hub = lay.hub;
        self.rail_hub_meters = Some(hub);
        self.rail_deflect_radius_m =
            fmg_js::min(9_200.0, fmg_js::max(self.base_radius_m * 1.25, math::hypot2(hub[0], hub[1]) * 2.45));
        self.used_hub_positions.push(hub);
        self.station_layout = Some(lay);
    }
}
