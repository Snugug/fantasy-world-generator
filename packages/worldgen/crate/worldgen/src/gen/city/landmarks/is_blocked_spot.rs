//! Port of packages/generator/src/city/landmarks/is-blocked-spot.ts.

use super::build_landmark_parts::build_landmark_parts;
use super::place_city_landmarks_args::{LocalRings, PlaceCityLandmarks, StreetAnchor, WaterRingEntry};
use super::street_segment_index::{landmark_part_ring, PendingInstitution, StreetSegmentIndex, LANDMARK_STREET_MARGIN_M};
use crate::core::{
    dequantize_city_meters, ArchitecturalStyle, CityStreetTier, InstitutionKind, InstitutionScale, Prng,
    SettlementScaleBand,
};
use crate::gen::architectural_styles::{select_style_signature_institutions, ArchitecturalStyleSpec, SignatureInstitutionContext};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, ring_bbox, CircleOccupancyGrid, Pt};
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::city::street_networks::{RailAnchorMode, StreetNetworkResult};
use crate::gen::city::walls_and_water::WallsAndWaterResult;
use crate::gen::city::wards_and_blocks::WardPartitionResult;
use fmg_js::math;
use rustc_hash::FxHashMap;

#[inline]
fn is_in_water_area_mask(x: f64, y: f64, e: &WaterRingEntry) -> bool {
    point_in_poly(x, y, e.ring) && !e.hole.is_some_and(|h| point_in_poly(x, y, h))
}

/// Part of `placeCityLandmarks`: `settlement`, `style`, `styleSpec`, `scaleBand`, `biome`, `center` and what goes with them.
pub fn place_city_landmarks_is_blocked_spot<'s, 'a>(
    ctx: &'s CitySiteContext<'a>,
    ward_part: &'s WardPartitionResult,
    streets: &'s StreetNetworkResult,
    walls_water: &'s WallsAndWaterResult,
    occupancy: &'s mut CircleOccupancyGrid,
    rng: &'s mut Prng,
) -> PlaceCityLandmarks<'s, 'a> {
    let settlement = ctx.settlement;
    let style = ctx.style;
    let scale_band = ctx.scale_band;
    let biome = ctx.biome;
    let center = ctx.center;
    let terrain_features = &settlement.physical_form.terrain_features;
    let water_features = &settlement.physical_form.water_features;
    // Reserve central plaza so buildings never collide with it
    occupancy.insert(ward_part.plaza_center[0], ward_part.plaza_center[1], ward_part.plaza_radius_m * 0.95);
    let water_ring_entries: Vec<WaterRingEntry<'s>> = walls_water
        .water_area_rings
        .iter()
        .map(|w| WaterRingEntry { ring: &w.ring, hole: w.hole.as_deref(), bbox: ring_bbox(&w.ring) })
        .collect();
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
    // Every street at ground level (not a tunnel, not a track): a landmark's parts keep clear of it by
    // LANDMARK_STREET_MARGIN_M beyond its edge.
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
    // Precompute drivable dry street midpoints to align & anchor civic/commercial landmarks organically along streets
    // (major and monumental institutions prefer the paved arterial and causeway boulevards).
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
            let l = math::hypot2(dx, dy);
            if l < 16.0 {
                continue;
            }
            let mx = (a[0] + b[0]) * 0.5;
            let my = (a[1] + b[1]) * 0.5;
            street_anchors.push(StreetAnchor {
                pos: [mx, my],
                angle_rad: math::atan2(dy, dx),
                dist_from_center: math::hypot2(mx - center[0], my - center[1]),
                half_w: line.width_m / 2.0,
                is_main_road,
            });
        }
    }
    fmg_js::sort::v8_sort_copy(&mut street_anchors, |a, b| a.dist_from_center - b.dist_from_center);
    let main_street_anchors: Vec<StreetAnchor> = street_anchors.iter().copied().filter(|a| a.is_main_road).collect();
    // Authoritative institutions + missing site-eligible style signature institutions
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
    // Ensure every rail-connected city gets a station landmark (monumental Grand Central at multi-line hubs)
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
    // Place transit hubs first, then primary markets/mills/manufactories, then granaries (right by mills),
    // then regular civic/craft institutions, and finally dependent shops/support buildings (warehouses,
    // customs-houses, bakeries, general stores, jewelers) so they cluster tightly beside their parent hubs.
    fn prio(k: InstitutionKind) -> f64 {
        use InstitutionKind as K;
        match k {
            K::RailStation => 0.0,
            K::Harbor | K::Skyport | K::TeleportationCircle => 1.0,
            K::Market | K::Mill | K::PaperMill | K::Manufactory => 2.0,
            K::Granary => 3.0,
            // LATE_SUPPORT_KINDS
            K::Warehouse | K::CustomsHouse | K::Bakery | K::GeneralStore | K::Jeweler => 5.0,
            _ => 4.0,
        }
    }
    fmg_js::sort::sort_by(&mut pending, |a, b| prio(a.kind) - prio(b.kind));
    let signatures = select_style_signature_institutions(
        style,
        &SignatureInstitutionContext {
            scale_band,
            terrain_features,
            water_features,
            biome,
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

impl<'s, 'a> PlaceCityLandmarks<'s, 'a> {
    /// `isBlockedSpot`.
    pub fn is_blocked_spot(&self, x: f64, y: f64, r: f64) -> bool {
        let ctx = self.ctx;
        if !ctx.local_river_runs.is_empty() && ctx.is_in_river(x, y, r * 0.65) {
            return true;
        }
        for e in &self.water_ring_entries {
            if x < e.bbox[0] - r || x > e.bbox[2] + r || y < e.bbox[1] - r || y > e.bbox[3] + r {
                continue;
            }
            if is_in_water_area_mask(x, y, e)
                || is_in_water_area_mask(x + r * 0.75, y, e)
                || is_in_water_area_mask(x - r * 0.75, y, e)
                || is_in_water_area_mask(x, y + r * 0.75, e)
                || is_in_water_area_mask(x, y - r * 0.75, e)
            {
                return true;
            }
        }
        let wall_reach = r * 0.55;
        for s in &self.wall_segs {
            let reach = wall_reach + s[4];
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) <= reach * reach {
                return true;
            }
        }
        for road in &ctx.incoming_roads {
            let reach = road.width_m * 0.65 + r * 0.5;
            let reach_sq = reach * reach;
            for pi in 0..road.pts.len().saturating_sub(1) {
                let a = road.pts[pi];
                let b = road.pts[pi + 1];
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        let rail_clear_base = 20.0;
        for rail_pts in &ctx.deflected_rail_corridors {
            let reach = rail_clear_base + r * 0.65;
            let reach_sq = reach * reach;
            for pi in 0..rail_pts.len().saturating_sub(1) {
                let a = rail_pts[pi];
                let b = rail_pts[pi + 1];
                let min_x = if a[0] < b[0] { a[0] } else { b[0] };
                let max_x = if a[0] > b[0] { a[0] } else { b[0] };
                let min_y = if a[1] < b[1] { a[1] } else { b[1] };
                let max_y = if a[1] > b[1] { a[1] } else { b[1] };
                if x < min_x - reach || x > max_x + reach || y < min_y - reach || y > max_y + reach {
                    continue;
                }
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        // The station: its tracks, platforms, throats and goods yard.
        // r is 0.72 × the landmark's size; its parts reach up to about 0.95 × size from the centre.
        if on_station_footprint(ctx.station.as_ref(), x, y, r * 1.35 + 4.0, false) {
            return true;
        }
        false
    }

    /// `localOf`: each kind's outline laid out once at the origin, unturned; a candidate turns and moves it.
    pub fn local_of(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> &LocalRings {
        let ctx = self.ctx;
        self.local_rings.entry((lm_style, kind, scale)).or_insert_with(|| {
            let rings: Vec<Vec<Pt>> =
                build_landmark_parts(kind, scale, ctx, 0.0, 0.0, 0.0, RailAnchorMode::Terminus, None, Some(lm_style), Some(lm_spec))
                    .iter()
                    .map(landmark_part_ring)
                    .collect();
            let mut reach = 0.0;
            for r in &rings {
                for p in r {
                    reach = fmg_js::max(reach, math::hypot2(p[0], p[1]));
                }
            }
            LocalRings { rings, reach }
        })
    }

    /// `reachOf`: how far a landmark's parts reach from its centre, metres.
    pub fn reach_of(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> f64 {
        self.local_of(kind, scale, lm_style, lm_spec).reach
    }

    /// `clearOfStreets`: whether a landmark of this kind and scale, placed here and turned so, stands
    /// clear of every street.
    #[allow(clippy::too_many_arguments)]
    pub fn clear_of_streets(
        &mut self,
        kind: InstitutionKind,
        scale: InstitutionScale,
        x: f64,
        y: f64,
        angle_rad: f64,
        lm_style: ArchitecturalStyle,
        lm_spec: &'static ArchitecturalStyleSpec,
    ) -> bool {
        let reach = self.local_of(kind, scale, lm_style, lm_spec).reach;
        // Nothing within reach of any part: clear.
        if !self.street_index.near(x, y, reach + LANDMARK_STREET_MARGIN_M) {
            return true;
        }
        let c = math::cos(angle_rad);
        let sn = math::sin(angle_rad);
        let moved: Vec<Vec<Pt>> = self.local_rings[&(lm_style, kind, scale)]
            .rings
            .iter()
            .map(|r| r.iter().map(|p| [x + p[0] * c - p[1] * sn, y + p[0] * sn + p[1] * c]).collect())
            .collect();
        self.street_index.clear(&moved, LANDMARK_STREET_MARGIN_M)
    }

    /// `isNearOceanHarbor`: distance to ocean waterfront so dry grain-processing landmarks (mill,
    /// granary, bakery) never sit in damp salt-air ocean harbor blocks when inland ground is available.
    pub fn is_near_ocean_harbor(&self, x: f64, y: f64, margin_m: f64) -> bool {
        let Some(wf) = self.ctx.harbor_waterfront.as_ref() else { return false };
        if !wf.is_ocean {
            return false;
        }
        let m_sq = margin_m * margin_m;
        if math::pow(x - wf.anchor_point[0], 2.0) + math::pow(y - wf.anchor_point[1], 2.0) < m_sq {
            return true;
        }
        let arc = &wf.shore_arc;
        let mut ai = 0;
        while ai + 1 < arc.len() {
            let a = arc[ai];
            let b = arc[ai + 1];
            if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) < m_sq {
                return true;
            }
            ai += 1;
        }
        false
    }

    /// `distToFreshwaterRiverBank`: distance from (x, y) to the nearest freshwater river bank (excluding ocean).
    pub fn dist_to_freshwater_river_bank(&self, x: f64, y: f64) -> f64 {
        let ctx = self.ctx;
        if ctx.local_river_runs.is_empty() {
            return f64::INFINITY;
        }
        let mut best = f64::INFINITY;
        for run in &ctx.local_river_runs {
            let half_w = run.half_width_m;
            let mut pi = 0;
            while pi + 1 < run.pts.len() {
                let a = run.pts[pi];
                let b = run.pts[pi + 1];
                let d = dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]).sqrt() - half_w;
                if d < best {
                    best = d;
                }
                pi += 1;
            }
        }
        fmg_js::max(0.0, best)
    }
}
