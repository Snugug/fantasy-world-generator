//! Polygon triangulation & single-triangulated shadow-range builder for `CityGpuScene`.
//!
//! Strict Z-order matching `c71a779d`:
//! - `b_under`: `fort_nodes` + landmark `Precinct` slabs (strictly BEFORE buildings & landmark roofs!)
//! - `b_shadow[0..4]`: height classes 1..=4, with landmark `Plinth` parts strictly BEFORE `Main`/`Wing`!
//! - `b_over`: interior non-shadow landmark features (`Courtyard`, `Water`, `Track`, `Subterranean`).

use super::city_scene::{ShadowClassRange, CITY_SHADOW_OFFSET_PER_CLASS_M};
use crate::bakeoff_tiles::city_codes::{
    building_role_code, fort_node_role_code, ground_role_code, landmark_role_code, project_quantized_into,
    water_role_code, ROLE_RUIN_MASONRY,
};
use crate::bakeoff_tiles::RawMesh;
use crate::core::city_geometry::{
    CityBuildingFootprint, CityGroundArea, CityGroundKind, CityLandmarkFeature, CityLandmarkPart,
    CityLandmarkPartRole, RealizedSettlementGeometry,
};
use crate::jsb::Int16Array;
use crate::polygon_fill::{fill_triangles, FillScratch};
use rustc_hash::FxHashMap;

#[derive(Default)]
pub(super) struct LocalPolyAcc {
    verts: Vec<f32>,
    indices: Vec<u32>,
    v_count: u32,
}

impl LocalPolyAcc {
    pub(super) fn push_ring(
        &mut self,
        outer_q: &[i16],
        holes_q: Option<&Option<Vec<Int16Array>>>,
        attrs: [f32; 4],
        sc: &mut PolyScratch,
    ) {
        project_quantized_into(outer_q, 0.0, 0.0, 1.0, &mut sc.pts);
        if sc.pts.len() < 3 { return; }
        sc.ring_starts.clear();
        if let Some(Some(hlist)) = holes_q {
            for h in hlist {
                project_quantized_into(&h[..], 0.0, 0.0, 1.0, &mut sc.hole);
                if sc.hole.len() >= 3 {
                    sc.ring_starts.push(sc.pts.len());
                    sc.pts.extend_from_slice(&sc.hole);
                }
            }
        }
        let tris = fill_triangles(&sc.pts, &sc.ring_starts, &mut sc.fill);
        if tris.is_empty() { return; }
        let base = self.v_count;
        let [fid, cat, sa, sb] = attrs;
        self.verts.reserve(sc.pts.len() * 6);
        for &[x, y] in &sc.pts {
            self.verts.extend_from_slice(&[x as f32, y as f32, fid, cat, sa, sb]);
        }
        self.indices.reserve(tris.len() * 3);
        for &[a, b, c] in tris {
            self.indices.extend_from_slice(&[base + a, base + b, base + c]);
        }
        self.v_count += sc.pts.len() as u32;
    }

    pub(super) fn append(&mut self, other: &Self) {
        if other.indices.is_empty() { return; }
        let base = self.v_count;
        self.verts.extend_from_slice(&other.verts);
        self.indices.reserve(other.indices.len());
        for &i in &other.indices { self.indices.push(base + i); }
        self.v_count += other.v_count;
    }

    pub(super) fn index_len(&self) -> u32 {
        self.indices.len() as u32
    }

    pub(super) fn into_raw(self) -> RawMesh {
        RawMesh { vertices: self.verts, indices: self.indices }
    }
}

#[derive(Default)]
pub(super) struct PolyScratch {
    pts: Vec<[f64; 2]>,
    hole: Vec<[f64; 2]>,
    ring_starts: Vec<usize>,
    fill: FillScratch,
}

fn push_ground(
    areas: &[CityGroundArea],
    check_rail: bool,
    style_idx: u32,
    ward_styles: &FxHashMap<String, u32>,
    ground: &mut LocalPolyAcc,
    rail_ground: &mut LocalPolyAcc,
    sc: &mut PolyScratch,
) {
    for g in areas {
        let style = g.style_index.or_else(|| ward_styles.get(&g.ward_id).copied()).unwrap_or(style_idx);
        let is_rail = check_rail
            && (g.kind == CityGroundKind::Platform
                || (g.kind == CityGroundKind::Park && g.tone == 2 && g.min_zoom <= 9)
                || (g.kind == CityGroundKind::CanopyZone && g.tone == 3 && g.style_index.is_none()));
        let attrs = [g.id as f32, style as f32, ground_role_code(g.kind), (g.min_zoom * 10 + (g.tone & 3)) as f32];
        let target = if is_rail { &mut *rail_ground } else { &mut *ground };
        target.push_ring(&g.ring[..], g.holes.as_ref(), attrs, sc);
    }
}

pub(super) fn push_buildings_bucketed(
    list: &[CityBuildingFootprint],
    id_base: u32,
    use_ward_style: bool,
    style_idx: u32,
    ward_styles: &FxHashMap<String, u32>,
    buckets: &mut [LocalPolyAcc; 4],
    sc: &mut PolyScratch,
) {
    for b in list {
        let style = b
            .style_index
            .or_else(|| use_ward_style.then(|| ward_styles.get(&b.ward_id).copied()).flatten())
            .unwrap_or(style_idx) as f32;
        let cls = (b.height_class.clamp(1, 4) - 1) as usize;
        let attrs = [(id_base + b.id) as f32, style, building_role_code(b.kind), (b.min_zoom * 10 + (b.roof_tone & 3)) as f32];
        buckets[cls].push_ring(&b.ring[..], b.holes.as_ref(), attrs, sc);
    }
}

fn landmark_tone(lm: &CityLandmarkFeature, part: &CityLandmarkPart) -> u32 {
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

fn push_forts_and_landmarks(
    geom: &RealizedSettlementGeometry,
    ward_styles: &FxHashMap<String, u32>,
    b_under: &mut LocalPolyAcc,
    b_plinth: &mut [LocalPolyAcc; 4],
    b_shadow: &mut [LocalPolyAcc; 4],
    b_over: &mut LocalPolyAcc,
    sc: &mut PolyScratch,
) {
    let style_idx = geom.style_index;
    let wall_style = geom.wall_style_index.unwrap_or(style_idx);
    for fn_node in &geom.fort_nodes {
        let ruined = fn_node.ruined.unwrap_or(false);
        let attrs = [
            (100_000 + fn_node.id) as f32,
            fn_node.style_index.unwrap_or(wall_style) as f32,
            fort_node_role_code(fn_node.kind, ruined),
            (fn_node.min_zoom * 10 + u32::from(ruined) * 3) as f32,
        ];
        b_under.push_ring(&fn_node.ring[..], None, attrs, sc);
    }
    for lm in &geom.landmarks {
        let style = lm.style_index.or_else(|| ward_styles.get(&lm.ward_id).copied()).unwrap_or(style_idx) as f32;
        let ruined = lm.ruined.unwrap_or(false);
        for (pi, part) in lm.parts.iter().enumerate() {
            let fid = (50_000 + lm.id * 16 + pi as u32) as f32;
            let role = if ruined { ROLE_RUIN_MASONRY } else { landmark_role_code(part.role) };
            let attrs = [fid, style, role, (lm.min_zoom * 10 + landmark_tone(lm, part)) as f32];
            let cls = (part.height_class.clamp(1, 4) - 1) as usize;
            match part.role {
                CityLandmarkPartRole::Precinct => b_under.push_ring(&part.ring[..], part.holes.as_ref(), attrs, sc),
                CityLandmarkPartRole::Plinth => b_plinth[cls].push_ring(&part.ring[..], part.holes.as_ref(), attrs, sc),
                CityLandmarkPartRole::Courtyard
                | CityLandmarkPartRole::Water
                | CityLandmarkPartRole::Track
                | CityLandmarkPartRole::Subterranean => b_over.push_ring(&part.ring[..], part.holes.as_ref(), attrs, sc),
                _ => b_shadow[cls].push_ring(&part.ring[..], part.holes.as_ref(), attrs, sc),
            }
        }
    }
}

pub(super) fn build_city_polygons(
    geom: &RealizedSettlementGeometry,
    ward_styles: &FxHashMap<String, u32>,
) -> (RawMesh, RawMesh, RawMesh, RawMesh, [ShadowClassRange; 4]) {
    let style_idx = geom.style_index;
    let wall_style = geom.wall_style_index.unwrap_or(style_idx);
    let mut sc = PolyScratch::default();
    let (mut ground, mut rail_ground, mut water) = (LocalPolyAcc::default(), LocalPolyAcc::default(), LocalPolyAcc::default());
    let mut b_under = LocalPolyAcc::default();
    let mut b_plinth: [LocalPolyAcc; 4] = std::array::from_fn(|_| LocalPolyAcc::default());
    let mut b_shadow: [LocalPolyAcc; 4] = std::array::from_fn(|_| LocalPolyAcc::default());
    let mut b_over = LocalPolyAcc::default();

    push_ground(&geom.ground_areas, true, style_idx, ward_styles, &mut ground, &mut rail_ground, &mut sc);
    for w in &geom.water_areas {
        let attrs = [w.id as f32, wall_style as f32, water_role_code(w.kind), (w.min_zoom * 10) as f32];
        water.push_ring(&w.ring[..], w.holes.as_ref(), attrs, &mut sc);
    }
    push_buildings_bucketed(&geom.buildings, 0, true, style_idx, ward_styles, &mut b_shadow, &mut sc);
    push_forts_and_landmarks(geom, ward_styles, &mut b_under, &mut b_plinth, &mut b_shadow, &mut b_over, &mut sc);
    if let Some(ref pu) = geom.peri_urban {
        push_ground(&pu.ground_areas, false, style_idx, ward_styles, &mut ground, &mut rail_ground, &mut sc);
        push_buildings_bucketed(&pu.buildings, 0, false, style_idx, ward_styles, &mut b_shadow, &mut sc);
    }

    let mut buildings = LocalPolyAcc::default();
    buildings.append(&b_under);
    let mut shadow_ranges = [ShadowClassRange::default(); 4];
    for cls in 0..4 {
        let first_index = buildings.index_len();
        buildings.append(&b_plinth[cls]);
        buildings.append(&b_shadow[cls]);
        let index_count = buildings.index_len() - first_index;
        shadow_ranges[cls] = ShadowClassRange {
            height_class: (cls + 1) as u8,
            offset_local: CITY_SHADOW_OFFSET_PER_CLASS_M * (cls + 1) as f32,
            first_index,
            index_count,
        };
    }
    buildings.append(&b_over);
    (ground.into_raw(), rail_ground.into_raw(), water.into_raw(), buildings.into_raw(), shadow_ranges)
}
