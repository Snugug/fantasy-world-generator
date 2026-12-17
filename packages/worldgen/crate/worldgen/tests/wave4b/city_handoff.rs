//! 3j. Wave 6C Invariant 1: Every regional `Land` route entering `urban-pad` meets a realized
//!     `CityStreetSegment` (or active regional bridge/ferry) within `<= 12 m` of its `urban-pad` crossing!

use super::{CityAudit, Wave4bStats};
use crate::transport_common::{decode_meter_pts, min_dist_to_lines};
use fmg_worldgen::core::{CityGroundKind, CityStreetTier};
use fmg_worldgen::gen::city::cadastral_fields::point_in_poly;
use fmg_worldgen::gen::city::geom_helpers::segment_intersection;

impl CityAudit<'_> {
    pub(super) fn audit_highway_handoffs(&self, st: &mut Wave4bStats) {
        let (ctx, geom) = (self.ctx, self.geom);
        let Some(pad_ga) = geom.ground_areas.iter().find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6) else {
            return;
        };
        let pad_ring = decode_meter_pts(&pad_ga.ring);
        let urban_street_lines: Vec<Vec<[f64; 2]>> = geom
            .streets
            .iter()
            .filter(|s| !matches!(s.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean))
            .map(|s| decode_meter_pts(&s.coords))
            .collect();
        for road in &ctx.incoming_roads {
            for w in road.pts.windows(2) {
                self.audit_pad_crossings((w[0], w[1]), road.route_id, &pad_ring, &urban_street_lines, st);
            }
        }
    }

    /// Each dry crossing of road segment `a`–`b` into the urban pad must meet a street within 12 m.
    fn audit_pad_crossings(
        &self,
        (a, b): ([f64; 2], [f64; 2]),
        route_id: impl std::fmt::Display,
        pad_ring: &[[f64; 2]],
        urban_street_lines: &[Vec<[f64; 2]>],
        st: &mut Wave4bStats,
    ) {
        let (ctx, sett, pond_rings) = (self.ctx, self.sett, &self.pond_rings);
        let pn = pad_ring.len();
        for pi in 0..pn {
            let (pa, pb) = (pad_ring[pi], pad_ring[(pi + 1) % pn]);
            let Some(hit) = segment_intersection(a[0], a[1], b[0], b[1], pa[0], pa[1], pb[0], pb[1]) else {
                continue;
            };
            let ph = [hit.x, hit.y];
            if ctx.is_in_ocean_or_lake(ph[0], ph[1])
                || ctx.is_in_river(ph[0], ph[1], 0.0)
                || !ctx.is_on_allowed_bank(ph[0], ph[1])
                || pond_rings.iter().any(|pr| point_in_poly(ph[0], ph[1], pr))
            {
                continue;
            }
            let min_d = min_dist_to_lines(&[ph], urban_street_lines);
            if min_d > 12.0 {
                st.highway_handoff_gaps.push(format!("{}#{} route#{} d={min_d:.1}m @ ({:.0},{:.0})", sett.name, sett.id, route_id, ph[0], ph[1]));
            }
        }
    }
}
