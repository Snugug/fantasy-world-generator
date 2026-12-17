//! Settlement audits about built works: quarry haul lanes, ArtificialLakes, rail spurs, Outer
//! Sprawl wards, spring pools, walls, and the watermills' millraces.

use super::{water_rings, CityAudit, Wave4bStats};
use crate::transport_common::{decode_meter_pts, min_dist_to_lines, ring_centroid};
use fmg_worldgen::core::{
    local_meters_to_lon_lat, AdministrativeTier, ArchitecturalStyle, ArchitectureLayeringMode, CityGroundKind, CityStreetTier, CityWaterKind,
    RuralSiteKind, SettlementScaleBand, WallTopology, WorldState,
};
use fmg_worldgen::gen::city::cadastral_fields::{point_in_poly, polygon_stats};
use fmg_worldgen::gen::city::geom_helpers::dist_point_to_segment_sq;
use fmg_worldgen::gen::city::walls_and_water::build_wall_circuit_ring::always_unwalled_styles_has;
use fmg_worldgen::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use fmg_worldgen::gen::rural_site_geometry::synthesize_rural_site_geometry;

impl CityAudit<'_> {
    /// 3b. Peri-urban QuarryPit haul-lane connectivity (100% within <= 30 m!)
    pub(super) fn audit_quarry_haul_lanes(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let Some(ref peri) = geom.peri_urban else { return };
        let mut all_roads: Vec<Vec<[f64; 2]>> = geom.streets.iter().map(|s| decode_meter_pts(&s.coords)).collect();
        if let Some(ref hs) = peri.streets {
            st.peri_haul_lanes_total += hs.len();
            for s in hs {
                all_roads.push(decode_meter_pts(&s.coords));
            }
        }
        for road in &ctx.incoming_roads {
            if road.pts.len() >= 2 {
                all_roads.push(road.pts.clone());
            }
        }
        for ga in &peri.ground_areas {
            if ga.kind != CityGroundKind::QuarryPit {
                continue;
            }
            st.quarry_pits_total += 1;
            let best_d = min_dist_to_lines(&decode_meter_pts(&ga.ring), &all_roads);
            if best_d > 30.0 {
                st.quarry_pits_disconnected.push(format!("{}#{} d={best_d:.1}m", sett.name, sett.id));
            }
        }
    }

    /// 3c. ArtificialLake: 0 streets intersecting Pond polygons & 0 Pond overlaps with Moats
    pub(super) fn audit_art_lakes(&self, st: &mut Wave4bStats) {
        let (geom, sett, pond_rings) = (self.geom, self.sett, &self.pond_rings);
        let moat_rings = water_rings(geom, CityWaterKind::Moat);
        if pond_rings.is_empty() {
            return;
        }
        'streets: for s in &geom.streets {
            if matches!(s.tier, CityStreetTier::Bridge | CityStreetTier::Subterranean | CityStreetTier::RailSpur) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            for w in pts.windows(2) {
                let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
                if pond_rings.iter().any(|pr| point_in_poly(mid[0], mid[1], pr)) {
                    st.streets_in_art_lake.push(format!("{}#{} st#{}", sett.name, sett.id, s.id));
                    break 'streets;
                }
            }
        }
        for pr in pond_rings {
            if pr.iter().any(|p| moat_rings.iter().any(|mr| point_in_poly(p[0], p[1], mr))) {
                st.art_lake_moat_overlaps.push(format!("{}#{}", sett.name, sett.id));
                break;
            }
        }
    }

    /// 3d. RailSpur tracks: 0 unbridged rail-spurs over river water!
    pub(super) fn audit_rail_spurs(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let rail_bridges: Vec<Vec<[f64; 2]>> = geom
            .streets
            .iter()
            .filter(|s| s.tier == CityStreetTier::RailSpur && s.rail_bridge == Some(true))
            .map(|s| decode_meter_pts(&s.coords))
            .collect();
        let wet_unbridged = |px: f64, py: f64| {
            (ctx.is_in_river(px, py, 0.0) || ctx.is_in_ocean_or_lake(px, py))
                && !rail_bridges.iter().any(|rb| rb.windows(2).any(|rw| dist_point_to_segment_sq(px, py, rw[0][0], rw[0][1], rw[1][0], rw[1][1]) < 64.0))
        };
        for s in &geom.streets {
            if s.tier != CityStreetTier::RailSpur || s.rail_bridge == Some(true) {
                continue;
            }
            let pts = decode_meter_pts(&s.coords);
            for w in pts.windows(2) {
                let len = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
                let steps = ((len / 10.0).ceil() as usize).clamp(2, 48);
                for k in 1..steps {
                    let t = k as f64 / steps as f64;
                    if wet_unbridged(w[0][0] + (w[1][0] - w[0][0]) * t, w[0][1] + (w[1][1] - w[0][1]) * t) {
                        st.unbridged_rail_spurs.push(format!("{}#{} st#{}", sett.name, sett.id, s.id));
                        return;
                    }
                }
            }
        }
    }

    /// 3g. Wave 5A: 0 `Outer Sprawl` wards inside realized city walls!
    pub(super) fn audit_outer_sprawl(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        if geom.walls.is_empty() {
            return;
        }
        let mut wall_rs: Vec<f64> = Vec::new();
        for w in &geom.walls {
            if w.enclosure_rank == 1 {
                for p in decode_meter_pts(&w.coords) {
                    wall_rs.push(fmg_worldgen::math::len2(p[0] - ctx.center[0], p[1] - ctx.center[1]));
                }
            }
        }
        if wall_rs.is_empty() {
            return;
        }
        wall_rs.sort_by(|a, b| a.total_cmp(b));
        let inner_wall_bound = wall_rs[wall_rs.len() / 4];
        for w in &geom.wards {
            if w.name == "Outer Sprawl" {
                let wd = fmg_worldgen::math::len2(w.centroid[0] - ctx.center[0], w.centroid[1] - ctx.center[1]);
                if wd < inner_wall_bound {
                    st.outer_sprawl_inside_walls.push(format!("{}#{} r={wd:.0}m < wall={inner_wall_bound:.0}m", sett.name, sett.id));
                }
            }
        }
    }

    /// 3h. Wave 5A: 0 spring pools overlapping realized walls or deflected rail corridors!
    pub(super) fn audit_spring_pools(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let Some(sp) = ctx.spring_sanctuary else { return };
        let wall_lines: Vec<Vec<[f64; 2]>> = geom.walls.iter().map(|w| decode_meter_pts(&w.coords)).collect();
        for wa in &geom.water_areas {
            if wa.kind != CityWaterKind::Pond || wa.ring.len() < 6 {
                continue;
            }
            let ring = decode_meter_pts(&wa.ring);
            let c = ring_centroid(&ring);
            if fmg_worldgen::math::len2(c[0] - sp.center[0], c[1] - sp.center[1]) > 140.0 {
                continue;
            }
            let pool_r = ring.iter().map(|p| fmg_worldgen::math::len2(p[0] - c[0], p[1] - c[1])).fold(0.0_f64, f64::max);
            let near = |lines: &[Vec<[f64; 2]>]| {
                lines.iter().any(|l| l.windows(2).any(|w| dist_point_to_segment_sq(c[0], c[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt() < pool_r + 2.0))
            };
            let hit_wall = near(&wall_lines);
            let hit_rail = near(&ctx.deflected_rail_corridors);
            if hit_wall || hit_rail {
                st.spring_wall_rail_overlaps.push(format!("{}#{} wall={hit_wall} rail={hit_rail}", sett.name, sett.id));
            }
        }
    }

    /// 3m. Wave 6C Invariant 7: Every non-village walled-style settlement (`allow_walls == true`)
    ///     with dry urban footprint `>= 25,000 m²` emits `walls.len() >= 1`!
    pub(super) fn audit_unwalled(&self, st: &mut Wave4bStats) {
        let (ctx, geom, sett) = (self.ctx, self.geom, self.sett);
        let wall_style = ctx.palimpsest.wall_style();
        let nomadic_can_wall = wall_style != ArchitecturalStyle::Nomadic
            || (sett.administrative_tier == AdministrativeTier::Capital
                && matches!(ctx.scale_band, SettlementScaleBand::City | SettlementScaleBand::Metropolis));
        let is_reocc = ctx.palimpsest.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin && ctx.palimpsest.substrate_style.is_some();
        let allow_walls = (ctx.scale_band != SettlementScaleBand::Village
            && !always_unwalled_styles_has(wall_style)
            && sett.physical_form.wall_topology != WallTopology::Unwalled
            && nomadic_can_wall)
            || is_reocc;
        if allow_walls && geom.walls.is_empty() {
            let dry_area = geom
                .ground_areas
                .iter()
                .find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6)
                .map(|g| polygon_stats(&decode_meter_pts(&g.ring)).area)
                .unwrap_or(0.0);
            if dry_area >= 25_000.0 {
                st.coastal_unwalled_capitals.push(format!("{}#{} style={wall_style:?} pad_area={dry_area:.0}m2", sett.name, sett.id));
            }
        }
    }
}

/// 4. Watermill millrace arms: BOTH endpoints must touch real river water (0 short gaps, 0 overshoots!)
pub fn audit_millraces(state: &WorldState, river_idx: &RiverCrossingIndex, st: &mut Wave4bStats) {
    let r = state.meta.planet_radius_meters;
    let Some(ref sites) = state.rural_sites else { return };
    for site in sites {
        if site.kind != RuralSiteKind::Watermill {
            continue;
        }
        let geom = synthesize_rural_site_geometry(state, site);
        if let Some(race) = geom.water_lines.iter().find(|w| w.kind == CityWaterKind::Canal) {
            let pts = decode_meter_pts(&race.coords);
            if pts.len() >= 2 {
                for (arm_label, end_pt) in [("intake", pts[0]), ("tailrace", pts[pts.len() - 1])] {
                    let [lon, lat] = local_meters_to_lon_lat(site.lon, site.lat, end_pt[0], end_pt[1], r);
                    if river_idx.query_river_water(lon, lat, 3.0, 4.0).is_none() {
                        st.millrace_arm_defects.push(format!("{}#{} ({arm_label})", site.name, site.id));
                    }
                }
            }
        }
    }
}
