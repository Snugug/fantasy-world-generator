//! City-local detail line compilers (`city_details` and `city_rail_details`) for `CityGpuScene`.
//!
//! - `city_details`: `lineKind` `20..=23` (building, landmark, courtyard, subterranean outlines),
//!   ALL gated to `min_zoom >= 10` (eliminating ghost wireframes at `z = 7..9.99`).
//!   Peri-urban `enclosure_rank == 0` hedgerows/walls/fences (`36..=38`) are emitted in `city_walls`.
//! - `city_rail_details`: `lineKind` `24` (platform coping edge) and `26..=34` (street-over-rail
//!   bridges, level crossings, and crossing rails, gated to `min_zoom >= 10`).

use super::city_scene_lines::{flush_local_lines, LocalQueuedLine};
use crate::bakeoff_tiles::city_codes::project_quantized_into;
use crate::core::city_geometry::{
    CityGroundKind, CityLandmarkPartRole, CityRailCrossing, CityStreetTier, RealizedSettlementGeometry,
};
use rustc_hash::FxHashMap;

pub(super) const LINE_KIND_BUILDING_OUTLINE: f64 = 20.0;
const LINE_KIND_LANDMARK_OUTLINE: f64 = 21.0;
pub(super) const LINE_KIND_COURTYARD_OUTLINE: f64 = 22.0;
const LINE_KIND_SUBTERRANEAN_OUTLINE: f64 = 23.0;
const LINE_KIND_PLATFORM_EDGE: f64 = 24.0;
const LINE_KIND_CROSSING_RAILS: f64 = 34.0;

pub(super) const BUILDING_OUTLINE_WIDTH_M: f64 = 0.7;
const LANDMARK_OUTLINE_WIDTH_M: f64 = 0.95;
const PLATFORM_EDGE_WIDTH_M: f64 = 0.6;
const RAIL_BRIDGE_SHADOW_SCALE: f64 = 1.25;

/// How a closed ring is stroked: its feature id, style, width, kind and the zoom it appears at.
#[derive(Clone, Copy)]
pub(super) struct RingStroke {
    pub(super) fid: f32,
    pub(super) style: u32,
    pub(super) width_m: f64,
    pub(super) kind: f64,
    pub(super) min_zoom: u32,
}

pub(super) fn push_closed_ring(
    out: &mut Vec<LocalQueuedLine>,
    stroke: RingStroke,
    ring_q: &[i16],
    buf: &mut Vec<[f64; 2]>,
) {
    let RingStroke { fid, style, width_m, kind, min_zoom } = stroke;
    project_quantized_into(ring_q, 0.0, 0.0, 1.0, buf);
    if buf.len() < 3 { return; }
    let mut closed = Vec::with_capacity(buf.len() + 1);
    closed.extend_from_slice(buf);
    closed.push(buf[0]);
    out.push(LocalQueuedLine { order: 0, fid, cat: style as f32, width_m, kind, min_zoom, start_dist_m: 0.0, pts: closed });
}

fn rail_crossing_kind_and_width(tier: CityStreetTier, crossing: CityRailCrossing, width_m: f64) -> (f64, f64) {
    let tier_off = match tier {
        CityStreetTier::Secondary => 1.0,
        CityStreetTier::Alley => 2.0,
        CityStreetTier::CanopyWalk => 3.0,
        _ => 0.0,
    };
    match crossing {
        CityRailCrossing::Bridge => (26.0 + tier_off, width_m * RAIL_BRIDGE_SHADOW_SCALE),
        CityRailCrossing::Level => (30.0 + tier_off, width_m),
        CityRailCrossing::Rails => (LINE_KIND_CROSSING_RAILS, width_m),
    }
}

fn append_building_and_landmark_outlines(
    geom: &RealizedSettlementGeometry,
    ward_styles: &FxHashMap<String, u32>,
    details: &mut Vec<LocalQueuedLine>,
    buf: &mut Vec<[f64; 2]>,
) {
    let style = geom.style_index;
    for b in &geom.buildings {
        let bs = b.style_index.or_else(|| ward_styles.get(&b.ward_id).copied()).unwrap_or(style);
        let min_z = b.min_zoom.saturating_sub(1).max(10);
        push_closed_ring(
            details,
            RingStroke {
                fid: b.id as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M, kind: LINE_KIND_BUILDING_OUTLINE,
                min_zoom: min_z,
            },
            &b.ring[..], buf,
        );
        if let Some(Some(ref holes)) = b.holes {
            for h in holes {
                push_closed_ring(
                    details,
                    RingStroke {
                        fid: b.id as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M * 0.85,
                        kind: LINE_KIND_COURTYARD_OUTLINE, min_zoom: min_z,
                    },
                    &h[..], buf,
                );
            }
        }
    }
    for lm in &geom.landmarks {
        let ls = lm.style_index.or_else(|| ward_styles.get(&lm.ward_id).copied()).unwrap_or(style);
        let ruined = lm.ruined.unwrap_or(false);
        let min_z = lm.min_zoom.saturating_sub(1).max(10);
        for (pi, part) in lm.parts.iter().enumerate() {
            let fid = (50_000 + lm.id * 16 + pi as u32) as f32;
            let kind = if ruined || part.role == CityLandmarkPartRole::Subterranean {
                LINE_KIND_SUBTERRANEAN_OUTLINE
            } else {
                LINE_KIND_LANDMARK_OUTLINE
            };
            push_closed_ring(
                details, RingStroke { fid, style: ls, width_m: LANDMARK_OUTLINE_WIDTH_M, kind, min_zoom: min_z },
                &part.ring[..], buf,
            );
        }
    }
}

fn append_peri_urban_building_outlines(
    geom: &RealizedSettlementGeometry,
    details: &mut Vec<LocalQueuedLine>,
    buf: &mut Vec<[f64; 2]>,
) {
    let Some(ref pu) = geom.peri_urban else { return };
    let style = geom.style_index;
    for b in &pu.buildings {
        let bs = b.style_index.unwrap_or(style);
        let min_z = b.min_zoom.saturating_sub(1).max(10);
        push_closed_ring(
            details,
            RingStroke {
                fid: b.id as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M, kind: LINE_KIND_BUILDING_OUTLINE,
                min_zoom: min_z,
            },
            &b.ring[..], buf,
        );
        if let Some(Some(ref holes)) = b.holes {
            for h in holes {
                push_closed_ring(
                    details,
                    RingStroke {
                        fid: b.id as f32, style: bs, width_m: BUILDING_OUTLINE_WIDTH_M * 0.85,
                        kind: LINE_KIND_COURTYARD_OUTLINE, min_zoom: min_z,
                    },
                    &h[..], buf,
                );
            }
        }
    }
}

pub(super) fn build_city_detail_lines(
    geom: &RealizedSettlementGeometry,
    ward_styles: &FxHashMap<String, u32>,
) -> (Vec<f32>, Vec<f32>) {
    let style = geom.style_index;
    let street_style = geom.street_style_index.unwrap_or(style);
    let (mut details, mut rail_details) = (Vec::new(), Vec::new());
    let mut buf = Vec::with_capacity(64);

    append_building_and_landmark_outlines(geom, ward_styles, &mut details, &mut buf);
    append_peri_urban_building_outlines(geom, &mut details, &mut buf);

    for g in &geom.ground_areas {
        if g.kind != CityGroundKind::Platform { continue; }
        let gs = g.style_index.or_else(|| ward_styles.get(&g.ward_id).copied()).unwrap_or(style);
        let min_z = g.min_zoom.saturating_sub(1).max(7);
        push_closed_ring(
            &mut rail_details,
            RingStroke {
                fid: g.id as f32, style: gs, width_m: PLATFORM_EDGE_WIDTH_M, kind: LINE_KIND_PLATFORM_EDGE,
                min_zoom: min_z,
            },
            &g.ring[..], &mut buf,
        );
    }
    for st in &geom.streets {
        let Some(crossing) = st.rail_crossing else { continue };
        project_quantized_into(&st.coords[..], 0.0, 0.0, 1.0, &mut buf);
        let (kind, width_m) = rail_crossing_kind_and_width(st.tier, crossing, st.width_meters);
        rail_details.push(LocalQueuedLine {
            order: 0,
            fid: st.id as f32,
            cat: street_style as f32,
            width_m,
            kind,
            min_zoom: st.min_zoom.saturating_sub(1).max(10),
            start_dist_m: 0.0,
            pts: buf.clone(),
        });
    }

    (flush_local_lines(details, false), flush_local_lines(rail_details, false))
}
