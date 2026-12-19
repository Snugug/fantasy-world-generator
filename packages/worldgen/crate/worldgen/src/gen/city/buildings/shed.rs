//! Port of packages/generator/src/city/buildings/shed.ts.

use super::build_footprint_geometry::find_ward_id_at;
use super::generate_city_buildings_args::GenerateCityBuildingsArgs;
use super::try_place_building::{CityBuildingsTryPlaceBuilding, StreetSeg};
use crate::core::{encode_meter_ring, CityBuildingFootprint, CityBuildingKind, CityStreetTier};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, polygon_centroid};
use crate::gen::city::street_networks::StreetNetworkResult;

/// Part of `generateCityBuildings`: `perSegCapPass1`, `goldenAngle`, `avgFootprint`, `maxAttempts`, `envelopeR`, `coreSpan` and what goes with them.
pub fn city_buildings_shed(args: &mut GenerateCityBuildingsArgs, part: &mut CityBuildingsTryPlaceBuilding) {
    let rng = &mut *args.rng;
    let occupancy = &mut *args.occupancy;
    part.collect_street_segs(args.streets);
    part.place_street_frontage(rng, occupancy);
    part.infill_blocks(rng, occupancy, args.profile);
    part.place_goods_shed();
}

impl CityBuildingsTryPlaceBuilding<'_, '_> {
    /// The street segments buildings may front (16 m or longer, on the surface, off the rails),
    /// nearest the center first.
    fn collect_street_segs(&mut self, streets: &StreetNetworkResult) {
        let (cx, cy) = (self.cx, self.cy);
        for line in &streets.raw_lines {
            if line.tier == CityStreetTier::Subterranean
                || line.tier == CityStreetTier::Bridge
                || line.tier == CityStreetTier::RailSpur
                || line.rail_crossing.is_some()
            {
                continue;
            }
            let half_line_w = line.width_m * 0.5;
            for pi in 0..line.pts.len().saturating_sub(1) {
                let a = line.pts[pi];
                let b = line.pts[pi + 1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let seg_len = crate::math::len2(dx, dy);
                if seg_len < 16.0 {
                    continue;
                }
                let mx = (a[0] + b[0]) * 0.5;
                let my = (a[1] + b[1]) * 0.5;
                self.street_segs.push(StreetSeg {
                    ax: a[0],
                    ay: a[1],
                    ux: dx / seg_len,
                    uy: dy / seg_len,
                    seg_len,
                    seg_ang: f64::atan2(dy, dx),
                    half_line_w,
                    mid_dist: crate::math::len2(mx - cx, my - cy),
                });
            }
        }
        self.street_segs.sort_by(|s1, s2| s1.mid_dist.total_cmp(&s2.mid_dist));
    }

    /// The goods shed straddles its siding (station-layout.ts), so it is placed here, not by the
    /// clearance rules above.
    fn place_goods_shed(&mut self) {
        let ctx = self.ctx;
        let shed = ctx.station.as_ref().and_then(|s| s.goods_shed.as_ref());
        if let Some(shed) = shed {
            let ring = ensure_closed_unique_ring(&ensure_winding(shed, true), 4.0);
            if let Some(ring) = ring {
                let c = polygon_centroid(&ring);
                let shed_ok = ctx.is_dry(c[0], c[1], 1.5)
                    && ring.iter().all(|p| ctx.is_dry(p[0], p[1], 0.5));
                if shed_ok {
                    let id = self.bldg_id;
                    self.bldg_id += 1;
                    self.buildings.push(CityBuildingFootprint {
                        id,
                        ward_id: find_ward_id_at(c[0], c[1], &self.ward_entries).to_string(),
                        kind: CityBuildingKind::Warehouse,
                        ring: encode_meter_ring(&ring),
                        holes: None,
                        roof_tone: 2,
                        height_class: 2,
                        min_zoom: 10,
                        style_index: Some(ctx.style_index),
                    });
                }
            }
        }
    }
}
