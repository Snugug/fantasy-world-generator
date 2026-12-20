//! Orchestrates building placement passes: street-segment indexing, street frontage,
//! interior block infill, and railway station goods-shed placement.

use super::build_footprint_geometry::find_ward_id_at;
use super::generate_city_buildings::BuildingGenArgs;
use super::try_place_building::{BuildingPlacer, StreetSeg};
use crate::core::{encode_meter_ring, CityBuildingFootprint, CityBuildingKind, CityStreetTier};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, polygon_centroid};
use crate::gen::city::street_networks::StreetNetworkResult;

/// Runs all building placement passes in deterministic order: street frontage, interior infill,
/// and the station goods shed.
pub(super) fn run_placement_passes(args: &mut BuildingGenArgs, placer: &mut BuildingPlacer) {
    let rng = &mut *args.rng;
    let occupancy = &mut *args.occupancy;
    placer.collect_street_segs(args.streets);
    placer.place_street_frontage(rng, occupancy);
    placer.infill_blocks(rng, occupancy, args.profile);
    placer.place_goods_shed();
}

impl BuildingPlacer<'_, '_> {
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

    /// Places the railway station's goods shed directly on its siding footprint, bypassing
    /// standard street-clearance rules.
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
