//! Port of packages/generator/src/city/site-context/road-conflict-at.ts.

use super::build_city_site_context_args::SiteBuild;
use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use crate::gen::city::geom_helpers::Pt;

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
        self.city_site_context_road_conflict_at_site_hub(None);
        // The hub is first sited for an estimate of the station's length. A station that does not fit
        // where it was sited is sited again for the length it lays out to (its throat ends).
        let (first0, unclear) = {
            let st = RoadConflictAtState::city_site_context_road_conflict_at_layout_at(self);
            let first = st.layout_at(st.hub0, false);
            let unclear = !st.fully_clear(&first);
            (first, unclear)
        };
        if unclear {
            self.city_site_context_road_conflict_at_site_hub(Some([first0.throat_ends_m.a, first0.throat_ends_m.b]));
        }
        let (lay, hub0) = {
            let mut st = RoadConflictAtState::city_site_context_road_conflict_at_layout_at(self);
            let first = if unclear { st.layout_at(st.hub0, false) } else { first0 };
            let found = st.city_site_context_road_conflict_at_road_conflict_at(&first);
            (st.city_site_context_road_conflict_at_part3(first, found), st.hub0)
        };
        let mut lay = lay;
        lay.moved_m = Some(crate::math::len2(lay.hub[0] - hub0[0], lay.hub[1] - hub0[1]));
        let hub = lay.hub;
        self.rail_hub_meters = Some(hub);
        self.rail_deflect_radius_m =
            f64::min(9_200.0, f64::max(self.base_radius_m * 1.25, crate::math::len2(hub[0], hub[1]) * 2.45));
        self.used_hub_positions.push(hub);
        self.station_layout = Some(lay);
    }
}
