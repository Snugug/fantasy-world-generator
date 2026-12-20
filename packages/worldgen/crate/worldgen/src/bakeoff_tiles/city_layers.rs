//! Direct idiomatic Rust compiler for the 7 representative city layers (`CityGround`,
//! `CityRailGround`, `CityWater`, `CityBuildings`, `CityStreets`, `CityRailTracks`, `CityWalls`)
//! plus `CityMicroLabels` extraction, reading straight from `RealizedSettlementGeometry`.

use super::city_codes::{
    ground_role_code, project_quantized_pairs, street_draw_order, street_line_kind, wall_line_kind, water_role_code,
    PolyMeshAcc, LINE_KIND_FREIGHT_TRACK, LINE_KIND_RAIL_BRIDGE_DECK, LINE_KIND_WATER,
};
use super::city_structures::{emit_buildings, emit_fort_nodes, emit_landmarks, emit_peri_urban_and_labels};
use super::line_extrude::{clip_tile_polyline_with_phase, LineSink, TileLineRun, DEFAULT_MAX_MITER};
use super::macro_lines::ActiveCityFootprint;
use super::types::RawMesh;
use crate::core::city_geometry::{
    CityGroundArea, CityGroundKind, CityStreetTier, CityWallSegment, CityWaterLine, RealizedSettlementGeometry,
};
use crate::jsb::Int16Array;
use crate::polygon_fill::FillScratch;
use crate::tile_clip::ClipBox;
use crate::tile_lines::LinePt;
use rustc_hash::FxHashMap;

/// Extracted city micro-label (ward or landmark) ready for `symbols.rs`.
#[derive(Clone, Debug)]
pub struct MicroLabelItem {
    pub x: f64,
    pub y: f64,
    pub text: String,
    pub is_ward: bool,
    pub min_zoom: u32,
    pub priority: f32,
}

/// Output polygon meshes and micro-labels from one city tile pass.
#[derive(Default)]
pub struct CityTilePolysAndLabels {
    pub ground: RawMesh,
    pub rail_ground: RawMesh,
    pub water: RawMesh,
    pub buildings: RawMesh,
    pub micro_labels: Vec<MicroLabelItem>,
}

pub(super) struct QueuedCityLine {
    pub order: u8,
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f64,
    pub scalar_b: f64,
    pub run: TileLineRun,
}

pub(super) struct CityTileAcc {
    pub z: u32,
    pub zoom_max: u32,
    pub ground: PolyMeshAcc,
    pub rail_ground: PolyMeshAcc,
    pub water: PolyMeshAcc,
    pub shadows: PolyMeshAcc,
    pub buildings: PolyMeshAcc,
    pub streets: Vec<QueuedCityLine>,
    pub rail_tracks: Vec<QueuedCityLine>,
    pub walls: Vec<QueuedCityLine>,
    pub micro_labels: Vec<MicroLabelItem>,
    pub scratch: FillScratch,
}

pub(super) struct CityPlace {
    pub ox: f64,
    pub oy: f64,
    pub scale: f64,
    pub line_clip: ClipBox,
    pub style_idx: u32,
    pub street_style: u32,
    pub wall_style: u32,
    pub ward_styles: FxHashMap<String, u32>,
}

fn line_clip_box(tu_per_m: f64, max_half_m: f64) -> ClipBox {
    let pad = (max_half_m * tu_per_m * 1.35).ceil().clamp(128.0, 2048.0);
    ClipBox::with_buffer(pad)
}

pub(super) fn project_holes(holes: Option<&Option<Vec<Int16Array>>>, ox: f64, oy: f64, scale: f64) -> Vec<Vec<[f64; 2]>> {
    let Some(Some(list)) = holes else {
        return Vec::new();
    };
    list.iter().map(|h| project_quantized_pairs(&h[..], ox, oy, scale)).collect()
}

fn city_touches_tile(geom: &RealizedSettlementGeometry, ox: f64, oy: f64, scale: f64, clip: ClipBox) -> bool {
    let [mut min_x, mut min_y, mut max_x, mut max_y] = geom.bounds_meters;
    if let Some(ref pu) = geom.peri_urban {
        min_x = min_x.min(pu.bounds_meters[0]);
        min_y = min_y.min(pu.bounds_meters[1]);
        max_x = max_x.max(pu.bounds_meters[2]);
        max_y = max_y.max(pu.bounds_meters[3]);
    }
    let tx0 = ox + min_x * scale;
    let tx1 = ox + max_x * scale;
    let ty0 = oy - max_y * scale;
    let ty1 = oy - min_y * scale;
    tx1 >= clip.lo && tx0 <= clip.hi && ty1 >= clip.lo && ty0 <= clip.hi
}

fn build_city_place(city: &ActiveCityFootprint) -> Option<CityPlace> {
    let geom = &city.geom;
    let line_clip = line_clip_box(city.tu_per_m, 11.0);
    if !city_touches_tile(geom, city.origin_x, city.origin_y, city.tu_per_m, line_clip) {
        return None;
    }
    let mut ward_styles = FxHashMap::default();
    for w in &geom.wards {
        ward_styles.insert(w.ward_id.clone(), w.style_index.unwrap_or(geom.style_index));
    }
    Some(CityPlace {
        ox: city.origin_x,
        oy: city.origin_y,
        scale: city.tu_per_m,
        line_clip,
        style_idx: geom.style_index,
        street_style: geom.street_style_index.unwrap_or(geom.style_index),
        wall_style: geom.wall_style_index.unwrap_or(geom.style_index),
        ward_styles,
    })
}

pub(super) fn emit_ground_areas(acc: &mut CityTileAcc, p: &CityPlace, areas: &[CityGroundArea], check_rail: bool) {
    for g in areas {
        if g.min_zoom > acc.zoom_max {
            continue;
        }
        let style = g
            .style_index
            .or_else(|| p.ward_styles.get(&g.ward_id).copied())
            .unwrap_or(p.style_idx);
        let is_rail = check_rail
            && (g.kind == CityGroundKind::Platform
                || (g.kind == CityGroundKind::Park && g.tone == 2 && g.min_zoom <= 9)
                || (g.kind == CityGroundKind::CanopyZone && g.tone == 3 && g.style_index.is_none()));
        let outer = project_quantized_pairs(&g.ring[..], p.ox, p.oy, p.scale);
        let holes = project_holes(g.holes.as_ref(), p.ox, p.oy, p.scale);
        let attrs = [g.id as f32, style as f32, ground_role_code(g.kind), (g.min_zoom * 10 + (g.tone & 3)) as f32];
        let target = if is_rail { &mut acc.rail_ground } else { &mut acc.ground };
        target.push_clipped_poly(&outer, &holes, attrs, &mut acc.scratch);
    }
}

fn emit_water_and_lines(acc: &mut CityTileAcc, p: &CityPlace, geom: &RealizedSettlementGeometry) {
    for w in &geom.water_areas {
        if w.min_zoom > acc.zoom_max {
            continue;
        }
        let outer = project_quantized_pairs(&w.ring[..], p.ox, p.oy, p.scale);
        let holes = project_holes(w.holes.as_ref(), p.ox, p.oy, p.scale);
        let attrs = [w.id as f32, p.wall_style as f32, water_role_code(w.kind), (w.min_zoom * 10) as f32];
        acc.water.push_clipped_poly(&outer, &holes, attrs, &mut acc.scratch);
    }
    emit_water_lines(acc, p, &geom.water_lines, p.wall_style, 0.0);
}

pub(super) fn emit_water_lines(acc: &mut CityTileAcc, p: &CityPlace, lines: &[CityWaterLine], style: u32, min_w: f64) {
    for wl in lines {
        if wl.min_zoom > acc.zoom_max {
            continue;
        }
        let proj = project_quantized_pairs(&wl.coords[..], p.ox, p.oy, p.scale);
        let sa = (wl.width_meters * p.scale).max(min_w);
        for run in clip_tile_polyline_with_phase(&proj, p.line_clip, 0.0) {
            acc.streets.push(QueuedCityLine {
                order: street_draw_order(LINE_KIND_WATER),
                fid: wl.id as f32,
                cat: style as f32,
                scalar_a: sa,
                scalar_b: f64::from(LINE_KIND_WATER),
                run,
            });
        }
    }
}

fn emit_streets_and_rails(acc: &mut CityTileAcc, p: &CityPlace, geom: &RealizedSettlementGeometry) {
    for st in &geom.streets {
        if st.min_zoom > acc.zoom_max || st.rail_crossing.is_some() {
            continue;
        }
        let proj = project_quantized_pairs(&st.coords[..], p.ox, p.oy, p.scale);
        let runs = clip_tile_polyline_with_phase(&proj, p.line_clip, 0.0);
        if runs.is_empty() {
            continue;
        }
        let sa = st.width_meters * p.scale;
        let (target, order, kind) = if st.rail_bridge.unwrap_or(false) {
            (&mut acc.rail_tracks, 0u8, LINE_KIND_RAIL_BRIDGE_DECK)
        } else if st.freight.unwrap_or(false) || st.tier == CityStreetTier::RailSpur {
            let k = if st.freight.unwrap_or(false) { LINE_KIND_FREIGHT_TRACK } else { 7.0 };
            (&mut acc.rail_tracks, 1u8, k)
        } else {
            let k = street_line_kind(st.tier);
            (&mut acc.streets, street_draw_order(k), k)
        };
        for run in runs {
            target.push(QueuedCityLine {
                order,
                fid: st.id as f32,
                cat: p.street_style as f32,
                scalar_a: sa,
                scalar_b: f64::from(kind),
                run,
            });
        }
    }
}

pub(super) fn emit_walls(acc: &mut CityTileAcc, p: &CityPlace, walls: &[CityWallSegment], default_style: u32) {
    for w in walls {
        if w.min_zoom > acc.zoom_max {
            continue;
        }
        let proj = project_quantized_pairs(&w.coords[..], p.ox, p.oy, p.scale);
        let kind = wall_line_kind(w.material, w.ruined.unwrap_or(false), w.enclosure_rank);
        let cat = w.style_index.unwrap_or(default_style) as f32;
        let sa = w.thickness_meters * p.scale;
        for run in clip_tile_polyline_with_phase(&proj, p.line_clip, 0.0) {
            acc.walls.push(QueuedCityLine {
                order: 0,
                fid: w.id as f32,
                cat,
                scalar_a: sa,
                scalar_b: f64::from(kind),
                run,
            });
        }
    }
}

fn flush_queued_lines(mut queued: Vec<QueuedCityLine>, sort: bool, sink: &mut LineSink<'_>) {
    if sort && queued.len() > 1 {
        queued.sort_by_key(|q| q.order);
    }
    let mut scratch: Vec<LinePt> = Vec::with_capacity(64);
    for q in &queued {
        sink.push_tile_run(&q.run, [q.fid, q.cat], q.scalar_a, q.scalar_b, DEFAULT_MAX_MITER, &mut scratch);
    }
}

/// Compiles all 7 city layers and extracts `CityMicroLabels` for active cities in tile at zoom `z`.
pub fn compile_city_layers(
    cities: &[ActiveCityFootprint],
    z: u32,
    streets_sink: &mut LineSink<'_>,
    rail_tracks_sink: &mut LineSink<'_>,
    walls_sink: &mut LineSink<'_>,
) -> CityTilePolysAndLabels {
    if z < 7 || cities.is_empty() {
        return CityTilePolysAndLabels::default();
    }
    let mut acc = CityTileAcc {
        z,
        zoom_max: z + 1,
        ground: PolyMeshAcc::default(),
        rail_ground: PolyMeshAcc::default(),
        water: PolyMeshAcc::default(),
        shadows: PolyMeshAcc::default(),
        buildings: PolyMeshAcc::default(),
        streets: Vec::new(),
        rail_tracks: Vec::new(),
        walls: Vec::new(),
        micro_labels: Vec::new(),
        scratch: FillScratch::default(),
    };
    for city in cities {
        let Some(place) = build_city_place(city) else { continue };
        let geom = &city.geom;
        emit_ground_areas(&mut acc, &place, &geom.ground_areas, true);
        emit_water_and_lines(&mut acc, &place, geom);
        emit_streets_and_rails(&mut acc, &place, geom);
        emit_walls(&mut acc, &place, &geom.walls, place.wall_style);
        emit_buildings(&mut acc, &place, &geom.buildings, true);
        emit_fort_nodes(&mut acc, &place, geom);
        emit_landmarks(&mut acc, &place, geom);
        emit_peri_urban_and_labels(&mut acc, &place, geom);
    }

    flush_queued_lines(acc.streets, true, streets_sink);
    flush_queued_lines(acc.rail_tracks, true, rail_tracks_sink);
    flush_queued_lines(acc.walls, false, walls_sink);

    let mut buildings = acc.shadows;
    buildings.append(&acc.buildings);

    CityTilePolysAndLabels {
        ground: acc.ground.into_raw(),
        rail_ground: acc.rail_ground.into_raw(),
        water: acc.water.into_raw(),
        buildings: buildings.into_raw(),
        micro_labels: acc.micro_labels,
    }
}
