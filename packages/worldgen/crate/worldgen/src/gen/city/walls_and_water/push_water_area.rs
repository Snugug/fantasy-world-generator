//! Port of packages/generator/src/city/walls-and-water/push-water-area.ts.

use super::build_wall_circuit_ring::{build_parallel_moat_rings, build_wall_circuit_ring, WaterAreaMask};
use super::generate_walls_and_water_args::GenerateWallsAndWaterArgs;
use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{
    encode_meter_polyline, encode_meter_ring, ArchitecturalStyle, Biome, CityWaterArea, CityWaterKind, CityWaterLine,
    InstitutionKind, ManmadeWaterFeature, SettlementScaleBand, SettlementTerrainFeature,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, rect_poly, regular_poly, rotate_translate, Pt};
use crate::gen::city::style_profiles::WaterworksFlavor;
use fmg_js::math;

impl WallsAndWaterIsNearRoadOrRailCorridor<'_, '_> {
    /// `pushWaterArea(kind, ringPts, minZoom, holePts?)`.
    pub fn push_water_area(&mut self, kind: CityWaterKind, ring_pts: &[Pt], min_zoom: u32, hole_pts: Option<&[Pt]>) {
        let Some(clean) = ensure_closed_unique_ring(ring_pts, 10.0) else { return };
        let clean_hole = match hole_pts {
            Some(h) => ensure_closed_unique_ring(h, 10.0),
            None => None,
        };
        let holes = clean_hole.as_ref().map(|h| vec![encode_meter_ring(&ensure_winding(h, false))]);
        let ring = encode_meter_ring(&ensure_winding(&clean, true));
        self.water_area_rings.push(WaterAreaMask { ring: clean, hole: clean_hole });
        self.water_areas.push(CityWaterArea { id: self.water_area_id, kind, ring, holes: Some(holes), min_zoom });
        self.water_area_id += 1;
    }
}

/// `pushWaterAreaPart` (the closure lives on the shared part state as a method).
pub struct WallsAndWaterPushWaterArea;

/// Part of `generateWallsAndWater`: `pushWaterArea`, `hasPortFeature`, `isWetlandOrCanalSite`.
pub fn walls_and_water_push_water_area(
    args: &mut GenerateWallsAndWaterArgs,
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor,
) -> WallsAndWaterPushWaterArea {
    let ctx = args.ctx;
    let profile = args.profile;
    let allow_walls = part.allow_walls;
    let base_radius_m = part.base_radius_m;
    let biome = part.biome;
    let cx = part.cx;
    let cy = part.cy;
    let primary_axis_rad = part.primary_axis_rad;
    let scale_band = part.scale_band;
    let settlement = part.settlement;
    let style = part.style;
    let terrain_features = part.terrain_features;
    let water_features = part.water_features;
    // 1. Civic Springhead Basin when a river source (`pts[0]`) lies inside the city (like Ferida):
    //    stone-rimmed springhead pool & paved fountain apron seamlessly feeding the headwaters!
    let m_per_deg_lat = ctx.state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * (settlement.lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    for rv in &ctx.state.rivers {
        if rv.coordinates.len() < 4 {
            continue;
        }
        let sx = (rv.coordinates[0] as f64 - settlement.lon) * m_per_deg_lon;
        let sy = (rv.coordinates[1] as f64 - settlement.lat) * m_per_deg_lat;
        if math::hypot2(sx - cx, sy - cy) <= base_radius_m * 1.15 && !ctx.is_in_ocean_or_lake(sx, sy) {
            let basin_r = fmg_js::min(34.0, fmg_js::max(20.0, base_radius_m * 0.055));
            let apron = regular_poly(12.0, basin_r + 11.0, primary_axis_rad, sx, sy);
            let pool = regular_poly(12.0, basin_r, primary_axis_rad, sx, sy);
            part.push_water_area(CityWaterKind::Quay, &apron, 9, Some(&pool));
            part.push_water_area(CityWaterKind::Pond, &pool, 8, None);
            break;
        }
    }

    // 2. Smooth parallel-bank city moat ONLY when connected to a real nearby river feeder canal
    //    (within 2200 m) or wetland/coastal water table — never floating jagged dry-plain moats!
    if allow_walls
        && (water_features.contains(&ManmadeWaterFeature::Moat)
            || (style == ArchitecturalStyle::SoutheastAsian && ctx.local_river_runs.is_empty()))
        && ctx.all_dry
    {
        // Locate nearest river point within 2200 m to supply the moat via a feeder canal.
        let mut nearest_river_pt: Option<(f64, Pt)> = None;
        for rv in &ctx.state.rivers {
            let vc = rv.coordinates.len() >> 1;
            for vi in 0..vc {
                let rx = (rv.coordinates[vi * 2] as f64 - settlement.lon) * m_per_deg_lon;
                let ry = (rv.coordinates[vi * 2 + 1] as f64 - settlement.lat) * m_per_deg_lat;
                let d = math::hypot2(rx - cx, ry - cy);
                if d <= base_radius_m + 1800.0 && nearest_river_pt.is_none_or(|(bd, _)| d < bd) {
                    nearest_river_pt = Some((d, [rx, ry]));
                }
            }
        }
        let is_wet_ground = biome == Biome::Wetland || biome == Biome::TropicalRainforest;
        if nearest_river_pt.is_some() || is_wet_ground {
            let base_ring = build_wall_circuit_ring(ctx, profile, part.outer_wall_scale + 0.022, args.rng);
            if let Some((outer_raw, inner_raw)) = build_parallel_moat_rings(&base_ring, 18.0) {
                let outer_clean = ensure_closed_unique_ring(&ensure_winding(&outer_raw, true), 20.0);
                let inner_clean = ensure_closed_unique_ring(&ensure_winding(&inner_raw, false), 10.0);
                if let (Some(outer_clean), Some(inner_clean)) = (outer_clean, inner_clean) {
                    part.push_water_area(CityWaterKind::Moat, &outer_clean, 10, Some(&inner_clean));
                    if let Some((_, r_pt)) = nearest_river_pt {
                        // Connect nearest outer moat corner to the river via a straight feeder canal!
                        if let Some(&m_pt) = outer_clean.iter().min_by(|a, b| {
                            math::hypot2(a[0] - r_pt[0], a[1] - r_pt[1])
                                .total_cmp(&math::hypot2(b[0] - r_pt[0], b[1] - r_pt[1]))
                        }) {
                            let feeder_len = math::hypot2(m_pt[0] - r_pt[0], m_pt[1] - r_pt[1]);
                            if (12.0..=2200.0).contains(&feeder_len) {
                                part.water_lines.push(CityWaterLine {
                                    id: part.water_line_id,
                                    kind: CityWaterKind::Canal,
                                    coords: encode_meter_polyline(&[m_pt, r_pt]),
                                    width_meters: 10.0,
                                    min_zoom: 9,
                                });
                                part.water_line_id += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    // Harbor waterfront quay, ocean breakwaters, and water-facing piers/river jetties
    let has_port_feature = terrain_features.contains(&SettlementTerrainFeature::Harbor)
        || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::Harbor || inst.kind == InstitutionKind::NavalYard);
    if let (Some(hw), true) = (ctx.harbor_waterfront.as_ref(), has_port_feature) {
        let shore_arc = &hw.shore_arc;
        let anchor_point = hw.anchor_point;
        let tangent_angle_rad = hw.tangent_angle_rad;
        let is_ocean = hw.is_ocean;
        let [nx, ny] = hw.water_normal;
        if shore_arc.len() >= 2 {
            part.water_lines.push(CityWaterLine {
                id: part.water_line_id,
                kind: CityWaterKind::Quay,
                coords: encode_meter_polyline(shore_arc),
                width_meters: if is_ocean { 12.0 } else { 8.5 },
                min_zoom: 8,
            });
            part.water_line_id += 1;
        }
        let tx = -ny;
        let ty = nx;
        let quay_len = if is_ocean {
            fmg_js::min(440.0, fmg_js::max(150.0, base_radius_m * 0.36))
        } else {
            fmg_js::min(160.0, fmg_js::max(65.0, base_radius_m * 0.18))
        };
        let quay_w = if is_ocean { 22.0 } else { 11.0 };
        let blocks_river_mouth =
            |x: f64, y: f64, margin_m: f64| -> bool { is_ocean && !ctx.local_river_runs.is_empty() && ctx.is_in_river(x, y, margin_m) };

        // Emit stone quay apron strictly on dry coast clear of any river mouth
        if !blocks_river_mouth(anchor_point[0], anchor_point[1], 16.0)
            && !blocks_river_mouth(anchor_point[0] + tx * (quay_len * 0.25), anchor_point[1] + ty * (quay_len * 0.25), 12.0)
            && !blocks_river_mouth(anchor_point[0] - tx * (quay_len * 0.25), anchor_point[1] - ty * (quay_len * 0.25), 12.0)
            && !blocks_river_mouth(anchor_point[0] + tx * (quay_len * 0.48), anchor_point[1] + ty * (quay_len * 0.48), 10.0)
            && !blocks_river_mouth(anchor_point[0] - tx * (quay_len * 0.48), anchor_point[1] - ty * (quay_len * 0.48), 10.0)
        {
            part.push_water_area(
                CityWaterKind::Quay,
                &rect_poly(quay_len, quay_w, tangent_angle_rad, anchor_point[0] - nx * 4.0, anchor_point[1] - ny * 4.0),
                8,
                None,
            );
        } else if !blocks_river_mouth(anchor_point[0], anchor_point[1], 16.0) {
            part.push_water_area(
                CityWaterKind::Quay,
                &rect_poly(quay_len * 0.45, quay_w, tangent_angle_rad, anchor_point[0] - nx * 4.0, anchor_point[1] - ny * 4.0),
                8,
                None,
            );
        }

        let river_half_w = ctx.local_river_runs.first().map(|r| r.half_width_m).unwrap_or(24.0);
        let pier_count = if is_ocean {
            match scale_band {
                SettlementScaleBand::Village => 3,
                SettlementScaleBand::Town => 4,
                SettlementScaleBand::City => 6,
                _ => 8,
            }
        } else {
            2
        };
        let pier_len = if is_ocean {
            match scale_band {
                SettlementScaleBand::Village => 42.0,
                SettlementScaleBand::Town => 60.0,
                SettlementScaleBand::City => 88.0,
                _ => 105.0,
            }
        } else {
            fmg_js::min(26.0, fmg_js::max(12.0, river_half_w * 0.55))
        };
        let pier_w = if is_ocean { 11.0 } else { 7.0 };
        for i in 0..pier_count {
            let frac = (i as f64 / (pier_count - 1) as f64 - 0.5) * if is_ocean { 0.86 } else { 0.65 };
            let root_x = anchor_point[0] + tx * (frac * quay_len);
            let root_y = anchor_point[1] + ty * (frac * quay_len);
            let px = root_x + nx * (pier_len * 0.45);
            let py = root_y + ny * (pier_len * 0.45);
            let tip_x = root_x + nx * (pier_len * 0.85);
            let tip_y = root_y + ny * (pier_len * 0.85);
            if blocks_river_mouth(root_x, root_y, 16.0) || blocks_river_mouth(px, py, 16.0) || blocks_river_mouth(tip_x, tip_y, 16.0) {
                continue;
            }
            if is_ocean || ctx.is_in_water(tip_x, tip_y, 0.0) {
                part.push_water_area(CityWaterKind::Quay, &rect_poly(pier_w, pier_len, tangent_angle_rad, px, py), 10, None);
            }
        }
        if is_ocean && scale_band != SettlementScaleBand::Village {
            let bw_len = fmg_js::max(90.0, pier_len * 1.45);
            for side in [-0.52, 0.52] {
                let bw_root_x = anchor_point[0] + tx * (side * quay_len * 1.12);
                let bw_root_y = anchor_point[1] + ty * (side * quay_len * 1.12);
                let bx = bw_root_x + nx * (bw_len * 0.48);
                let by = bw_root_y + ny * (bw_len * 0.48);
                let bw_tip_x = bw_root_x + nx * (bw_len * 0.92);
                let bw_tip_y = bw_root_y + ny * (bw_len * 0.92);
                if blocks_river_mouth(bw_root_x, bw_root_y, 18.0)
                    || blocks_river_mouth(bx, by, 18.0)
                    || blocks_river_mouth(bw_tip_x, bw_tip_y, 18.0)
                {
                    continue;
                }
                part.push_water_area(
                    CityWaterKind::Quay,
                    &rect_poly(15.0, bw_len, tangent_angle_rad + if side > 0.0 { -0.35 } else { 0.35 }, bx, by),
                    10,
                    None,
                );
            }
        }
    } else if settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing)
        && ctx.harbor_waterfront.is_some()
    {
        part.water_lines.push(CityWaterLine {
            id: part.water_line_id,
            kind: CityWaterKind::Quay,
            coords: encode_meter_polyline(&ctx.harbor_waterfront.as_ref().unwrap().shore_arc),
            width_meters: 8.0,
            min_zoom: 11,
        });
        part.water_line_id += 1;
    }
    // Central Mexican chinampa canals strictly gated on wetland / canal site
    let is_wetland_or_canal_site = biome == Biome::Wetland
        || terrain_features.contains(&SettlementTerrainFeature::Canals)
        || water_features.contains(&ManmadeWaterFeature::Canal);
    if style == ArchitecturalStyle::CentralMexican && is_wetland_or_canal_site {
        let count = match scale_band {
            SettlementScaleBand::Village => 3,
            SettlementScaleBand::Town => 5,
            _ => 7,
        };
        let chinampa_angle = primary_axis_rad;
        for i in 0..count {
            let off = (i as f64 - (count - 1) as f64 * 0.5) * 32.0;
            let dist = base_radius_m * 0.58;
            let [px, py] = rotate_translate(&[[dist, off]], chinampa_angle, cx, cy)[0];
            let strip = ensure_closed_unique_ring(&rect_poly(85.0, 10.0, chinampa_angle, px, py), 10.0);
            if let Some(strip) = strip {
                if ctx.is_dry(px, py, 6.0) {
                    part.push_water_area(CityWaterKind::Canal, &strip, 11, None);
                }
            }
        }
    } else if water_features.contains(&ManmadeWaterFeature::Canal)
        && style != ArchitecturalStyle::CentralMexican
        && style != ArchitecturalStyle::NagaAmphibious
    {
        // Only emit feeder canals anchored to a real river or waterfront
        let anchor: Option<Pt> = match ctx.harbor_waterfront.as_ref() {
            Some(hw) => Some(hw.anchor_point),
            None => ctx.local_river_runs.first().and_then(|r| r.pts.first().copied()),
        };
        if let Some(anchor) = anchor {
            let to_center_ang = math::atan2(cy - anchor[1], cx - anchor[0]);
            let p0: Pt = anchor;
            let p1: Pt = [
                anchor[0] + math::cos(to_center_ang) * fmg_js::min(240.0, base_radius_m * 0.38),
                anchor[1] + math::sin(to_center_ang) * fmg_js::min(240.0, base_radius_m * 0.38),
            ];
            if math::hypot2(p1[0] - cx, p1[1] - cy) > 85.0 {
                part.water_lines.push(CityWaterLine {
                    id: part.water_line_id,
                    kind: CityWaterKind::Canal,
                    coords: encode_meter_polyline(&[p0, p1]),
                    width_meters: 10.0,
                    min_zoom: 11,
                });
                part.water_line_id += 1;
            }
        }
    }
    // Southeast Asian rectilinear hydraulic Baray reservoir
    if style == ArchitecturalStyle::SoutheastAsian && scale_band != SettlementScaleBand::Village {
        let baray_dist = base_radius_m * 0.58;
        let bx = cx + math::cos(primary_axis_rad) * baray_dist;
        let by = cy + math::sin(primary_axis_rad) * baray_dist;
        if ctx.is_dry(bx, by, 40.0) {
            let baray_poly = ensure_closed_unique_ring(
                &rect_poly(
                    fmg_js::min(240.0, base_radius_m * 0.42),
                    fmg_js::min(120.0, base_radius_m * 0.22),
                    primary_axis_rad,
                    bx,
                    by,
                ),
                40.0,
            );
            if let Some(baray_poly) = baray_poly {
                part.push_water_area(CityWaterKind::Baray, &baray_poly, 10, None);
            }
        }
    }
    // South Asian stepwell
    if style == ArchitecturalStyle::SouthAsian
        && (scale_band != SettlementScaleBand::Village || water_features.contains(&ManmadeWaterFeature::Reservoir))
    {
        let sx = cx + math::cos(primary_axis_rad + 0.9) * base_radius_m * 0.34;
        let sy = cy + math::sin(primary_axis_rad + 0.9) * base_radius_m * 0.34;
        if ctx.is_dry(sx, sy, 20.0) {
            let sw = ensure_closed_unique_ring(&rect_poly(38.0, 28.0, primary_axis_rad, sx, sy), 15.0);
            if let Some(sw) = sw {
                part.push_water_area(CityWaterKind::Stepwell, &sw, 11, None);
            }
        }
    }
    // Maya karst aguada reservoir or Hillside Burrow millpond or Living Flora sap basin
    if style == ArchitecturalStyle::Maya
        || style == ArchitecturalStyle::LivingFlora
        || (style == ArchitecturalStyle::HillsideBurrow && profile.waterworks_flavor == WaterworksFlavor::Millpond)
    {
        let ax = cx + math::cos(primary_axis_rad + 1.4) * base_radius_m * 0.38;
        let ay = cy + math::sin(primary_axis_rad + 1.4) * base_radius_m * 0.38;
        if ctx.is_dry(ax, ay, 24.0) {
            part.push_water_area(
                CityWaterKind::Pond,
                &regular_poly(14.0, fmg_js::max(18.0, base_radius_m * 0.06), 0.0, ax, ay),
                11,
                None,
            );
        }
    }
    WallsAndWaterPushWaterArea
}
