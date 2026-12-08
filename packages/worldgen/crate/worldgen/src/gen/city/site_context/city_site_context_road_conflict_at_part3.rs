//! Port of packages/generator/src/city/site-context/city-site-context-road-conflict-at-part3.ts.

use super::city_site_context_road_conflict_at_args::RoadConflictAtState;
use super::road_conflict_at_2::FoundSite;
use crate::gen::city::station_layout::StationLayout;

impl RoadConflictAtState<'_, '_> {
    /// Part of `citySiteContextRoadConflictAt`: Set-up. Returns the station with `onDryLand` set; the
    /// caller sets `movedM`, `railHubMeters`, `railDeflectRadiusM` and `usedHubPositions`.
    pub(crate) fn city_site_context_road_conflict_at_part3(&self, first: StationLayout, found: Option<FoundSite>) -> StationLayout {
        match found {
            Some(site) => {
                let mut lay = match site {
                    FoundSite::First => first,
                    FoundSite::At(lay) => lay,
                };
                lay.on_dry_land = Some(true);
                lay
            }
            None => {
                // Nothing clear within reach: keep the first layout, moved off the plaza if it can be.
                let mut lay: Option<StationLayout> = None;
                for &[along, across_m, _] in &self.offsets {
                    let ox = self.rux2 * along - self.ruy2 * across_m;
                    let oy = self.ruy2 * along + self.rux2 * across_m;
                    if self.plaza_hit(&first, ox, oy) {
                        continue;
                    }
                    if along != 0.0 || across_m != 0.0 {
                        lay = Some(self.layout_at([self.hub0[0] + ox, self.hub0[1] + oy], false));
                    }
                    break;
                }
                let mut lay = lay.unwrap_or(first);
                lay.on_dry_land = Some(!self.wet_footprint(&self.not_bridged(&lay)));
                lay
            }
        }
    }
}
