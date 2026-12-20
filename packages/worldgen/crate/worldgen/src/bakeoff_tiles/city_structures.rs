//! Building, landmark, fortification node, peri-urban belt, and micro-label emitters for `city_layers.rs`.
//! Uses single-triangulation + shadow-offset emission for interior structures and reusable clip scratch.

use super::city_codes::{
    building_role_code, fort_node_role_code, landmark_role_code, project_quantized_into, CITY_CLIP_MAX,
    CITY_CLIP_MIN, LINE_KIND_DIRT_TRACK, ROLE_RUIN_MASONRY, ROLE_SHADOW,
};
use super::city_layers::{
    emit_ground_areas, emit_walls, emit_water_lines, CityPlace, CityTileAcc, MicroLabelItem, QueuedCityLine,
};
use super::line_extrude::clip_tile_polyline_with_phase;
use crate::core::city_geometry::{
    CityBuildingFootprint, CityLandmarkFeature, CityLandmarkPart, CityLandmarkPartRole, CityMicroLabelKind,
    RealizedSettlementGeometry,
};

pub fn emit_buildings(acc: &mut CityTileAcc, p: &CityPlace, list: &[CityBuildingFootprint], use_ward_style: bool) {
    if acc.z < 9 {
        return;
    }
    for b in list {
        if b.min_zoom > acc.zoom_max {
            continue;
        }
        let style = b
            .style_index
            .or_else(|| use_ward_style.then(|| p.ward_styles.get(&b.ward_id).copied()).flatten())
            .unwrap_or(p.style_idx) as f32;
        let sh = 1.8 * f64::from(b.height_class) * p.scale;
        let sh_attrs = [b.id as f32, style, ROLE_SHADOW, (b.min_zoom * 10 + u32::from(b.height_class)) as f32];
        let b_attrs = [b.id as f32, style, building_role_code(b.kind), (b.min_zoom * 10 + (b.roof_tone & 3)) as f32];
        acc.buildings.push_with_shadow(
            &mut acc.shadows,
            &b.ring[..],
            b.holes.as_ref(),
            p.ox,
            p.oy,
            p.scale,
            sh,
            b_attrs,
            sh_attrs,
            &mut acc.clip,
            &mut acc.scratch,
        );
    }
}

fn landmark_part_tone(lm: &CityLandmarkFeature, part: &CityLandmarkPart) -> u32 {
    if lm.ruined.unwrap_or(false) {
        match part.role {
            CityLandmarkPartRole::Precinct | CityLandmarkPartRole::Plinth => 0,
            CityLandmarkPartRole::Courtyard => 1,
            CityLandmarkPartRole::Tower | CityLandmarkPartRole::Dome => 3,
            _ => 2,
        }
    } else {
        part.roof_tone & 3
    }
}

pub fn emit_fort_nodes(acc: &mut CityTileAcc, p: &CityPlace, geom: &RealizedSettlementGeometry) {
    if acc.z < 9 {
        return;
    }
    for fn_node in &geom.fort_nodes {
        if fn_node.min_zoom > acc.zoom_max {
            continue;
        }
        let ruined = fn_node.ruined.unwrap_or(false);
        let attrs = [
            (100_000 + fn_node.id) as f32,
            fn_node.style_index.unwrap_or(p.wall_style) as f32,
            fort_node_role_code(fn_node.kind, ruined),
            (fn_node.min_zoom * 10 + u32::from(ruined) * 3) as f32,
        ];
        acc.buildings.push_quantized_poly(
            &fn_node.ring[..],
            None,
            p.ox,
            p.oy,
            p.scale,
            0.0,
            attrs,
            &mut acc.clip,
            &mut acc.scratch,
        );
    }
}

pub fn emit_landmarks(acc: &mut CityTileAcc, p: &CityPlace, geom: &RealizedSettlementGeometry) {
    if acc.z < 9 {
        return;
    }
    for lm in &geom.landmarks {
        if lm.min_zoom > acc.zoom_max {
            continue;
        }
        let style = lm.style_index.or_else(|| p.ward_styles.get(&lm.ward_id).copied()).unwrap_or(p.style_idx) as f32;
        let ruined = lm.ruined.unwrap_or(false);
        for (pi, part) in lm.parts.iter().enumerate() {
            let fid = (50_000 + lm.id * 16 + pi as u32) as f32;
            let role = if ruined { ROLE_RUIN_MASONRY } else { landmark_role_code(part.role) };
            let b_attrs = [fid, style, role, (lm.min_zoom * 10 + landmark_part_tone(lm, part)) as f32];
            let casts_shadow = !matches!(
                part.role,
                CityLandmarkPartRole::Courtyard
                    | CityLandmarkPartRole::Water
                    | CityLandmarkPartRole::Track
                    | CityLandmarkPartRole::Subterranean
                    | CityLandmarkPartRole::Precinct
            );
            if casts_shadow {
                let sh = 1.8 * f64::from(part.height_class) * p.scale;
                let sh_attrs = [fid, style, ROLE_SHADOW, (lm.min_zoom * 10 + u32::from(part.height_class)) as f32];
                acc.buildings.push_with_shadow(
                    &mut acc.shadows,
                    &part.ring[..],
                    part.holes.as_ref(),
                    p.ox,
                    p.oy,
                    p.scale,
                    sh,
                    b_attrs,
                    sh_attrs,
                    &mut acc.clip,
                    &mut acc.scratch,
                );
            } else {
                acc.buildings.push_quantized_poly(
                    &part.ring[..],
                    part.holes.as_ref(),
                    p.ox,
                    p.oy,
                    p.scale,
                    0.0,
                    b_attrs,
                    &mut acc.clip,
                    &mut acc.scratch,
                );
            }
        }
    }
}

pub fn emit_peri_urban_and_labels(acc: &mut CityTileAcc, p: &CityPlace, geom: &RealizedSettlementGeometry) {
    if let Some(ref pu) = geom.peri_urban {
        emit_ground_areas(acc, p, &pu.ground_areas, false);
        emit_water_lines(acc, p, &pu.water_lines, p.style_idx, 1.2);
        for st in pu.streets.as_deref().unwrap_or(&[]) {
            if st.min_zoom > acc.zoom_max {
                continue;
            }
            project_quantized_into(&st.coords[..], p.ox, p.oy, p.scale, &mut acc.clip.line_pts);
            let sa = (st.width_meters * p.scale).max(1.2);
            for run in clip_tile_polyline_with_phase(&acc.clip.line_pts, p.line_clip, 0.0) {
                acc.streets.push(QueuedCityLine {
                    order: 3,
                    fid: (1_500_000 + st.id) as f32,
                    cat: p.style_idx as f32,
                    scalar_a: sa,
                    scalar_b: f64::from(LINE_KIND_DIRT_TRACK),
                    run,
                });
            }
        }
        emit_walls(acc, p, &pu.enclosures, p.style_idx);
        emit_buildings(acc, p, &pu.buildings, false);
    }
    for lbl in &geom.labels {
        if lbl.min_zoom > acc.z {
            continue;
        }
        let lx = p.ox + lbl.x_meters * p.scale;
        let ly = p.oy - lbl.y_meters * p.scale;
        if lx < CITY_CLIP_MIN || lx > CITY_CLIP_MAX || ly < CITY_CLIP_MIN || ly > CITY_CLIP_MAX {
            continue;
        }
        acc.micro_labels.push(MicroLabelItem {
            x: lx,
            y: ly,
            text: lbl.text.clone(),
            is_ward: lbl.kind == CityMicroLabelKind::Ward,
            min_zoom: lbl.min_zoom,
            priority: lbl.priority as f32,
        });
    }
}
