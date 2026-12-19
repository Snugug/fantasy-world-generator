//! Port of packages/generator/src/city/site-context/transit-hubs.ts.

use super::build_city_site_context_args::SiteBuild;
use super::push_gate_entry::avg_angle;
use super::station_outline::station_outline;
use crate::core::{
    CityRailServiceEndBands, CityRailServicePath, CityTransitHubs, CityTransitRailServices, InstitutionKind, RailThroatEnd,
    RailThroatEnds,
};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::{StationEnd, StationLayout};
use fmg_js::JsObject;
use std::f64::consts::PI;

fn throat_end(e: StationEnd) -> RailThroatEnd {
    match e {
        StationEnd::A => RailThroatEnd::A,
        StationEnd::B => RailThroatEnd::B,
    }
}

fn band(b: [f64; 2]) -> [u32; 2] {
    [b[0] as u32, b[1] as u32]
}

/// The station's services as the tiles read them: which end each route leaves by and the
/// path each service takes through the station.
fn rail_services(l: &StationLayout) -> CityTransitRailServices {
    let mut route_ends: JsObject<RailThroatEnd> = JsObject::new();
    for (k, v) in l.route_ends.iter() {
        route_ends.insert(&k, throat_end(*v));
    }
    CityTransitRailServices {
        throat_ends_m: RailThroatEnds { a: l.throat_ends_m.a, b: l.throat_ends_m.b },
        route_ends: Some(route_ends),
        paths: l
            .service_paths
            .iter()
            .map(|p| CityRailServicePath {
                service_id: p.service_id,
                from: p.from.map(throat_end),
                to: p.to.map(throat_end),
                pts: p.pts.clone(),
                end_weights: p.end_weights.clone(),
                track_band: band(p.track_band),
                end_bands: CityRailServiceEndBands {
                    from: p.end_bands.from.map(band),
                    to: p.end_bands.to.map(band),
                },
                freight: if l.freight_tracks.contains(&p.track) { Some(true) } else { None },
            })
            .collect(),
    }
}

impl SiteBuild<'_> {
    /// The teleportation circle's hub and deflection radius, when the settlement has one.
    fn place_teleport_hub(&mut self) -> (Option<Pt>, f64) {
        let settlement = self.settlement;
        let mut teleport_hub_meters: Option<Pt> = None;
        let mut teleport_deflect_radius_m = 0.0;
        let has_teleport_hub = !self.bearings.teleport.is_empty()
            || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::TeleportationCircle);
        if has_teleport_hub {
            let pref = avg_angle(&self.bearings.teleport, self.primary_axis_rad + PI * 0.72);
            let hub = self.pick_distinct_dry_hub(
                pref,
                &[0.33, 0.50, 0.65, 0.28],
                840.0,
                f64::max(150.0, f64::min(480.0, self.base_radius_m * 0.24)),
                34.0,
            );
            teleport_hub_meters = Some(hub);
            teleport_deflect_radius_m =
                f64::min(9_200.0, f64::max(self.base_radius_m * 1.25, crate::math::len2(hub[0], hub[1]) * 2.45));
            self.used_hub_positions.push(hub);
        }
        (teleport_hub_meters, teleport_deflect_radius_m)
    }

    /// Part of `buildCitySiteContext`: `teleportHubMeters`, `teleportDeflectRadiusM`, `hasTeleportHub`, `transitHubs`.
    pub(crate) fn city_site_context_transit_hubs(&mut self) -> CityTransitHubs {
        let (teleport_hub_meters, teleport_deflect_radius_m) = self.place_teleport_hub();
        let lay = self.station_layout.as_ref();
        CityTransitHubs {
            road_hand_off_radius_m: self.road_hand_off_radius_m,
            rail_hub_meters: self.rail_hub_meters,
            rail_is_through: self.rail_is_through,
            rail_deflect_radius_m: self.rail_deflect_radius_m,
            // tiles/src/city-tile.ts: +axis points to the a end (the layout's own u points a→b).
            rail_axis_rad: lay.map_or(0.0, |l| f64::atan2(-l.u[1], -l.u[0])),
            rail_throat_ends_m: lay.map_or(RailThroatEnds { a: 0.0, b: 0.0 }, |l| RailThroatEnds {
                a: l.throat_ends_m.a,
                b: l.throat_ends_m.b,
            }),
            rail_station_outline_m: Some(lay.map(station_outline)),
            rail_services: Some(lay.map(rail_services)),
            rail_approaches: self.rail_approaches.clone().map(Some),
            harbor_hub_meters: self.harbor_hub_meters,
            harbor_deflect_radius_m: self.harbor_deflect_radius_m,
            skyport_hub_meters: self.skyport_hub_meters,
            skyport_deflect_radius_m: self.skyport_deflect_radius_m,
            teleport_hub_meters,
            teleport_deflect_radius_m,
        }
    }
}
