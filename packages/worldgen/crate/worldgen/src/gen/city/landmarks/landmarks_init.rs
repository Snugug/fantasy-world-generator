//! Initialization of `PlaceCityLandmarks` (occupancy reservation including Spring Sanctuary,
//! water/wall/street indices, pending institution ordering) split out of `is_blocked_spot.rs`.

use super::place_city_landmarks_args::{PlaceCityLandmarks, StreetAnchor, WaterRingEntry};
use super::street_segment_index::{PendingInstitution, StreetSegmentIndex};
use crate::core::{
    dequantize_city_meters, CityStreetTier, InstitutionKind, InstitutionScale, Prng, SettlementScaleBand,
};
use crate::gen::architectural_styles::{select_style_signature_institutions, SignatureInstitutionContext};
use crate::gen::city::geom_helpers::{ring_bbox, CircleOccupancyGrid};
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;
use rustc_hash::FxHashMap;

pub fn place_city_landmarks_is_blocked_spot<'s, 'a>(
    ctx: &'s CitySiteContext<'a>,
    ward_part: &'s WardPartitionResult,
    streets: &'s StreetNetworkResult,
    walls_water: &'s WallsAndWaterResult,
    occupancy: &'s mut CircleOccupancyGrid,
    rng: &'s mut Prng,
) -> PlaceCityLandmarks<'s, 'a> {
    // Reserve central plaza AND Civic Spring Sanctuary so landmarks/buildings never collide with them!
    occupancy.insert(ward_part.plaza_center[0], ward_part.plaza_center[1], ward_part.plaza_radius_m * 0.95);
    if let Some(sp) = ctx.spring_sanctuary {
        occupancy.insert(sp.center[0], sp.center[1], sp.exclusion_radius_m);
    }

    let water_ring_entries: Vec<WaterRingEntry<'s>> = walls_water
        .water_area_rings
        .iter()
        .map(|w| WaterRingEntry { ring: &w.ring, hole: w.hole.as_deref(), bbox: ring_bbox(&w.ring) })
        .collect();
    let wall_segs = wall_clearance_segments(walls_water);
    let street_index = street_segment_index(streets);
    let street_anchors = street_anchors_by_distance(streets, ctx.center);
    let main_street_anchors: Vec<StreetAnchor> = street_anchors.iter().copied().filter(|a| a.is_main_road).collect();
    let pending = pending_institutions(ctx);
    PlaceCityLandmarks {
        ctx,
        ward_part,
        streets,
        walls_water,
        occupancy,
        rng,
        water_ring_entries,
        wall_segs,
        street_index,
        local_rings: FxHashMap::default(),
        street_anchors,
        main_street_anchors,
        pending,
        landmarks: Vec::new(),
        lm_seq: 1,
    }
}

/// Each wall segment as `[ax, ay, bx, by, halfThickness]` in meters.
fn wall_clearance_segments(walls_water: &WallsAndWaterResult) -> Vec<[f64; 5]> {
    let mut wall_segs: Vec<[f64; 5]> = Vec::new();
    for w in &walls_water.walls {
        let n = w.coords.len() >> 1;
        let half_t = w.thickness_meters * 0.6;
        for i in 0..n.saturating_sub(1) {
            wall_segs.push([
                dequantize_city_meters(w.coords[i * 2] as f64),
                dequantize_city_meters(w.coords[i * 2 + 1] as f64),
                dequantize_city_meters(w.coords[(i + 1) * 2] as f64),
                dequantize_city_meters(w.coords[(i + 1) * 2 + 1] as f64),
                half_t,
            ]);
        }
    }
    wall_segs
}

/// Every surface street segment, for testing landmark outlines against.
fn street_segment_index(streets: &StreetNetworkResult) -> StreetSegmentIndex {
    let mut street_index = StreetSegmentIndex::new();
    for line in &streets.raw_lines {
        if line.tier == CityStreetTier::RailSpur || line.tier == CityStreetTier::Subterranean {
            continue;
        }
        let mut i = 0;
        while i + 1 < line.pts.len() {
            street_index.add(line.pts[i], line.pts[i + 1], line.width_m / 2.0);
            i += 1;
        }
    }
    street_index
}

/// The midpoints of the arterial, secondary and causeway segments a landmark may front, nearest
/// the center first.
fn street_anchors_by_distance(streets: &StreetNetworkResult, center: [f64; 2]) -> Vec<StreetAnchor> {
    let mut street_anchors: Vec<StreetAnchor> = Vec::new();
    for line in &streets.raw_lines {
        if line.tier != CityStreetTier::Arterial
            && line.tier != CityStreetTier::Secondary
            && line.tier != CityStreetTier::Causeway
        {
            continue;
        }
        if line.rail_crossing.is_some() {
            continue;
        }
        let is_main_road = line.tier == CityStreetTier::Arterial || line.tier == CityStreetTier::Causeway;
        for i in 0..line.pts.len().saturating_sub(1) {
            let a = line.pts[i];
            let b = line.pts[i + 1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let l = crate::math::len2(dx, dy);
            if l < 16.0 {
                continue;
            }
            let mx = (a[0] + b[0]) * 0.5;
            let my = (a[1] + b[1]) * 0.5;
            street_anchors.push(StreetAnchor {
                pos: [mx, my],
                angle_rad: f64::atan2(dy, dx),
                dist_from_center: crate::math::len2(mx - center[0], my - center[1]),
                half_w: line.width_m / 2.0,
                is_main_road,
            });
        }
    }
    street_anchors.sort_by(|&a, &b| a.dist_from_center.total_cmp(&b.dist_from_center));
    street_anchors
}

/// Placement order of the kinds: the station first, then the transit hubs, then trade and industry.
fn prio(k: InstitutionKind) -> f64 {
    use InstitutionKind as K;
    match k {
        K::RailStation => 0.0,
        K::Harbor | K::Skyport | K::TeleportationCircle => 1.0,
        K::Market | K::Mill | K::PaperMill | K::Manufactory => 2.0,
        K::Granary => 3.0,
        K::Warehouse | K::CustomsHouse | K::Bakery | K::GeneralStore | K::Jeweler => 5.0,
        _ => 4.0,
    }
}

/// The settlement's institutions in placement order, with a rail station and the style's signature
/// institutions added where the settlement has none of that kind.
fn pending_institutions(ctx: &CitySiteContext) -> Vec<PendingInstitution> {
    let settlement = ctx.settlement;
    let scale_band = ctx.scale_band;
    let central_station_scale = match scale_band {
        SettlementScaleBand::Village => InstitutionScale::Standard,
        SettlementScaleBand::Town => InstitutionScale::Major,
        _ => InstitutionScale::Monumental,
    };
    let first_ward_id = || settlement.wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string());
    let mut pending: Vec<PendingInstitution> = settlement
        .institutions
        .iter()
        .map(|inst| PendingInstitution {
            id: inst.id.clone(),
            kind: inst.kind,
            scale: if inst.kind == InstitutionKind::RailStation && ctx.rail_station_mode == RailStationMode::Central {
                central_station_scale
            } else {
                inst.scale
            },
            ward_id: match &inst.anchored_ward_id {
                Some(id) => id.clone(),
                None => first_ward_id(),
            },
        })
        .collect();
    let mut present_kinds: Vec<InstitutionKind> = pending.iter().map(|p| p.kind).collect();
    if ctx.rail_station_mode != RailStationMode::None && !present_kinds.contains(&InstitutionKind::RailStation) {
        present_kinds.push(InstitutionKind::RailStation);
        pending.insert(
            0,
            PendingInstitution {
                id: "sig-rail-station".to_string(),
                kind: InstitutionKind::RailStation,
                scale: if ctx.rail_station_mode == RailStationMode::Central {
                    central_station_scale
                } else if scale_band == SettlementScaleBand::Village {
                    InstitutionScale::Minor
                } else {
                    InstitutionScale::Major
                },
                ward_id: first_ward_id(),
            },
        );
    }
    pending.sort_by(|a, b| prio(a.kind).total_cmp(&prio(b.kind)));
    push_signature_institutions(ctx, &mut pending, &mut present_kinds);
    pending
}

/// Adds the style's signature institutions whose kind the settlement lacks.
fn push_signature_institutions(ctx: &CitySiteContext, pending: &mut Vec<PendingInstitution>, present_kinds: &mut Vec<InstitutionKind>) {
    let settlement = ctx.settlement;
    let first_ward_id = || settlement.wards.first().map(|w| w.id.clone()).unwrap_or_else(|| "ward-0".to_string());
    let signatures = select_style_signature_institutions(
        ctx.style,
        &SignatureInstitutionContext {
            scale_band: ctx.scale_band,
            terrain_features: &settlement.physical_form.terrain_features,
            water_features: &settlement.physical_form.water_features,
            biome: ctx.biome,
            administrative_tier: Some(settlement.administrative_tier),
        },
    );
    let mut sig_idx = 1;
    for sig in &signatures {
        if present_kinds.contains(&sig.rule.kind) {
            continue;
        }
        present_kinds.push(sig.rule.kind);
        pending.push(PendingInstitution {
            id: format!("sig-{sig_idx}"),
            kind: sig.rule.kind,
            scale: sig.rule.default_scale,
            ward_id: first_ward_id(),
        });
        sig_idx += 1;
    }
}
