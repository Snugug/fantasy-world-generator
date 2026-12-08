//! Port of packages/generator/src/city/landmarks/landmark-parts-part2.ts.

use super::build_landmark_parts_args::BuildLandmarkPartsArgs;
use super::push_part::LandmarkPartsPushPart;
use super::rail_station_building::station_building_parts;
use super::street_segment_index::{StreetSegmentIndex, LANDMARK_STREET_MARGIN_M};
use crate::core::{
    ArchitecturalStyle as St, CityLandmarkPartRole as Role, InstitutionKind as K, SettlementTerrainFeature,
};
use crate::gen::city::geom_helpers::{
    cross_poly, ellipse_poly, gear_poly, inset_poly, polygon_centroid, rect_poly, regular_poly, rotate_translate,
    u_shape_poly, Pt,
};
use crate::gen::city::station_layout::StationPlatformKind;
use crate::gen::city::street_networks::RailAnchorMode;
use fmg_js::math;
use std::f64::consts::PI;

/// Part of `buildLandmarkParts`: Set-up.
pub fn landmark_parts_landmark_parts_part2(
    args: &BuildLandmarkPartsArgs,
    mut streets: Option<&mut StreetSegmentIndex>,
    push_part_part: &mut LandmarkPartsPushPart,
) {
    let angle_rad = args.angle_rad;
    let ctx = args.ctx;
    let cx = args.cx;
    let cy = args.cy;
    let kind = args.kind;
    let rail_mode = args.rail_mode;
    let s = push_part_part.s;
    let style = push_part_part.style;
    let pp = push_part_part;
    let at = |x: f64, y: f64| -> Pt { rotate_translate(&[[x, y]], angle_rad, cx, cy)[0] };
    if kind == K::Temple || kind == K::Shrine || kind == K::Monastery || kind == K::Necropolis {
        if style == St::EgyptianMesopotamian
            || style == St::CentralMexican
            || style == St::Maya
            || style == St::SoutheastAsian
            || style == St::Mississippian
        {
            // Stepped pyramid / ziggurat / platform mound / temple-mountain
            pp.push_part(&rect_poly(s * 1.35, s * 1.35, angle_rad, cx, cy), Role::Precinct, 1, 0, None);
            pp.push_part(&rect_poly(s * 1.0, s * 1.0, angle_rad, cx, cy), Role::Plinth, 2, 1, None);
            pp.push_part(&rect_poly(s * 0.65, s * 0.65, angle_rad, cx, cy), Role::Main, 3, 2, None);
            pp.push_part(&rect_poly(s * 0.32, s * 0.32, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        } else if style == St::Puebloan {
            // Sunken subterranean Kiva circle
            pp.push_part(&regular_poly(16.0, s * 0.72, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            pp.push_part(&regular_poly(16.0, s * 0.5, angle_rad, cx, cy), Role::Subterranean, 2, 2, None);
        } else if style == St::MedievalEuropean || style == St::EasternSlavic {
            // Cruciform cathedral / onion-dome sobor
            pp.push_part(&cross_poly(s * 1.3, s * 0.45, angle_rad, cx, cy), Role::Main, 3, 1, None);
            pp.push_part(&regular_poly(10.0, s * 0.24, angle_rad, cx, cy), Role::Dome, 4, 2, None);
        } else if style == St::IslamicPersianate || style == St::WestAfrican || style == St::EastAsian {
            // Walled courtyard sanctuary / pagoda
            let outer = rect_poly(s * 1.25, s * 1.05, angle_rad, cx, cy);
            let inner = inset_poly(&outer, 0.52, Some([cx, cy]));
            pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
            pp.push_part(&regular_poly(8.0, s * 0.24, angle_rad, cx, cy), Role::Dome, 4, 3, None);
        } else if style == St::ClockworkAutomaton || style == St::InsectoidHive {
            let outer = if style == St::ClockworkAutomaton {
                gear_poly(10.0, s * 0.72, s * 0.54, angle_rad, cx, cy)
            } else {
                regular_poly(6.0, s * 0.72, angle_rad, cx, cy)
            };
            pp.push_part(&outer, Role::Main, 3, 1, None);
            pp.push_part(&regular_poly(8.0, s * 0.28, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        } else if style == St::SylvanCanopy || style == St::LivingFlora {
            // Elevated octagonal bough-sanctuary / living grove pavilion
            pp.push_part(&regular_poly(8.0, s * 0.82, angle_rad + PI / 8.0, cx, cy), Role::Plinth, 1, 0, None);
            pp.push_part(&regular_poly(8.0, s * 0.56, angle_rad, cx, cy), Role::Main, 3, 1, None);
            pp.push_part(&regular_poly(8.0, s * 0.24, angle_rad + PI / 8.0, cx, cy), Role::Dome, 4, 3, None);
        } else {
            pp.push_part(&rect_poly(s * 1.2, s * 0.8, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            pp.push_part(&rect_poly(s * 0.9, s * 0.56, angle_rad, cx, cy), Role::Main, 3, 2, None);
        }
    } else if kind == K::Arena || kind == K::Racecourse || kind == K::Theater {
        if kind == K::Racecourse {
            let outer = ellipse_poly(s * 1.35, s * 0.62, 20.0, angle_rad, cx, cy);
            let inner = ellipse_poly(s * 0.92, s * 0.34, 16.0, angle_rad, cx, cy);
            pp.push_part(&outer, Role::Track, 2, 1, Some(&inner));
        } else if kind == K::Arena {
            if style == St::CentralMexican || style == St::Maya {
                // I-shaped Tlachtli / Pitz ball-court
                pp.push_part(&rect_poly(s * 1.25, s * 0.65, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
                pp.push_part(&rect_poly(s * 0.95, s * 0.32, angle_rad, cx, cy), Role::Courtyard, 1, 2, None);
            } else {
                let outer = ellipse_poly(s * 0.85, s * 0.68, 18.0, angle_rad, cx, cy);
                let inner = ellipse_poly(s * 0.45, s * 0.34, 14.0, angle_rad, cx, cy);
                pp.push_part(&outer, Role::Main, 3, 1, Some(&inner));
            }
        } else {
            // Semicircular theater wedge
            let mut pts: Vec<Pt> = vec![[0.0, 0.0]];
            for i in 0..=8 {
                let a = (i as f64 / 8.0) * PI;
                pts.push([math::cos(a) * s * 0.68, math::sin(a) * s * 0.68]);
            }
            pp.push_part(&rotate_translate(&pts, angle_rad, cx, cy), Role::Main, 2, 1, None);
        }
    } else if kind == K::Observatory || kind == K::TeleportationCircle || kind == K::Skyport {
        let outer = regular_poly(16.0, s * 0.72, angle_rad, cx, cy);
        let inner = regular_poly(16.0, s * 0.46, angle_rad, cx, cy);
        pp.push_part(&outer, Role::Precinct, 1, 0, Some(&inner));
        pp.push_part(
            &regular_poly(8.0, s * 0.28, angle_rad, cx, cy),
            if kind == K::Skyport { Role::Tower } else { Role::Dome },
            4,
            3,
            None,
        );
    } else if kind == K::RailStation {
        // Local +y faces the town, local −y the platforms (placed from the laid-out station).
        if ctx.station.as_ref().is_some_and(|st| st.building.is_some()) {
            station_building_parts(ctx, &mut |pts, role, h, tone| pp.push_part(&pts, role, h, tone, None));
        } else {
            // No dry site for the building beside this station: a station house at the given point.
            pp.push_part(&rect_poly(s * 1.65, s * 0.62, angle_rad, cx, cy), Role::Main, 3, 1, None);
        }
        // Platform canopies over the middle of the platforms (all of them at a monumental station, the
        // platform by the building elsewhere), never over the tracks.
        if let Some(station) = ctx.station.as_ref() {
            let pax: Vec<&Vec<Pt>> = station
                .platforms
                .iter()
                .filter(|p| p.kind == StationPlatformKind::Side || p.kind == StationPlatformKind::Island)
                .map(|p| &p.ring)
                .collect();
            let mut chosen: Vec<&Vec<Pt>> = pax.clone();
            if rail_mode != RailAnchorMode::Central && !pax.is_empty() {
                let mut best = pax[0];
                let mut best_d = f64::INFINITY;
                for &p in &pax {
                    let c = polygon_centroid(p);
                    let dd = math::hypot2(c[0] - cx, c[1] - cy);
                    if dd < best_d {
                        best_d = dd;
                        best = p;
                    }
                }
                chosen = vec![best];
            }
            for r in chosen {
                let e01: Pt = [r[1][0] - r[0][0], r[1][1] - r[0][1]];
                let e12: Pt = [r[2][0] - r[1][0], r[2][1] - r[1][1]];
                let len = math::hypot2(e01[0], e01[1]);
                let wid = math::hypot2(e12[0], e12[1]);
                if len < 20.0 || wid < 1.6 {
                    continue;
                }
                let c = polygon_centroid(r);
                let ang = math::atan2(e01[1], e01[0]);
                let canopy_l = len * 0.45;
                let whole = rect_poly(canopy_l, wid - 0.8, ang, c[0], c[1]);
                let Some(streets) = streets.as_deref_mut() else {
                    pp.push_part(&whole, Role::Wing, 1, 2, None);
                    continue;
                };
                if streets.clear(std::slice::from_ref(&whole), LANDMARK_STREET_MARGIN_M / 2.0) {
                    pp.push_part(&whole, Role::Wing, 1, 2, None);
                    continue;
                }
                // A street bridged over the platform: the canopy stops either side of it (a canopy of at
                // least 6 m each side, E).
                let ux = math::cos(ang);
                let uy = math::sin(ang);
                let mut clear_at = |sv: f64| -> bool {
                    streets.clear(
                        &[rect_poly(1.0, wid - 0.8, ang, c[0] + ux * sv, c[1] + uy * sv)],
                        LANDMARK_STREET_MARGIN_M / 2.0,
                    )
                };
                let mut from: Option<f64> = None;
                let mut emits: Vec<(f64, f64)> = Vec::new();
                let mut sv = -canopy_l / 2.0;
                while sv <= canopy_l / 2.0 + 1e-9 {
                    if clear_at(sv) {
                        if from.is_none() {
                            from = Some(sv);
                        }
                    } else if let Some(f) = from {
                        emits.push((f - 0.5, sv - 0.5));
                        from = None;
                    }
                    sv += 1.0;
                }
                if let Some(f) = from {
                    emits.push((f - 0.5, canopy_l / 2.0));
                }
                // `emit(a, b)` (deferred: the street index is borrowed by `clearAt` above; emitting
                // only pushes parts, so the order of parts is unchanged).
                for (a, b) in emits {
                    let s0 = fmg_js::max(-canopy_l / 2.0, a);
                    let s1 = fmg_js::min(canopy_l / 2.0, b);
                    if s1 - s0 < 6.0 {
                        continue;
                    }
                    let m = (s0 + s1) / 2.0;
                    pp.push_part(&rect_poly(s1 - s0, wid - 0.8, ang, c[0] + ux * m, c[1] + uy * m), Role::Wing, 1, 2, None);
                }
            }
        }
    } else if kind == K::Harbor || kind == K::NavalYard {
        let is_boathouse_or_dock = kind == K::NavalYard
            || style == St::NorseScandinavian
            || style == St::Polynesian
            || style == St::LivingFlora
            || style == St::ClockworkAutomaton
            || style == St::NagaAmphibious;
        if is_boathouse_or_dock {
            // Boathouses, canoe sheds, docks & naval yards: compact landward shed with waterward slipway/jetty (+Y)
            let hall_d = fmg_js::min(9.5, s * 0.34);
            let hall_off = at(0.0, -hall_d * 0.25);
            pp.push_part(&rect_poly(s * 1.18, hall_d, angle_rad, hall_off[0], hall_off[1]), Role::Main, 2, 1, None);
            let pier_len = fmg_js::min(24.0, s * 0.72);
            let pier_off = at(0.0, hall_d * 0.25 + pier_len * 0.42);
            pp.push_part(
                &rect_poly(fmg_js::min(7.0, s * 0.22), pier_len, angle_rad, pier_off[0], pier_off[1]),
                Role::Wing,
                1,
                2,
                None,
            );
        } else {
            // Stone harbor quay: long masonry embankment running parallel along the shoreline, with a heavy
            // stone sea-wall coping along the waterward edge (+Y = +waterNormal) where vessels moor broadside
            // and a low customs portico / port storehouse set on the landward side of the quay deck.
            let quay_l = fmg_js::min(96.0, fmg_js::max(36.0, s * 2.2));
            let quay_d = fmg_js::min(10.5, fmg_js::max(6.5, s * 0.32));
            let wall_d = fmg_js::min(3.2, quay_d * 0.3);
            pp.push_part(&rect_poly(quay_l, quay_d, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            let sea_wall_off = at(0.0, quay_d * 0.5 - wall_d * 0.5);
            pp.push_part(&rect_poly(quay_l, wall_d, angle_rad, sea_wall_off[0], sea_wall_off[1]), Role::Wing, 1, 2, None);
            let house_d = fmg_js::min(5.2, quay_d * 0.48);
            let house_off = at(0.0, -quay_d * 0.5 + house_d * 0.5 + 0.5);
            pp.push_part(&rect_poly(quay_l * 0.48, house_d, angle_rad, house_off[0], house_off[1]), Role::Main, 2, 1, None);
        }
    } else if kind == K::Palace || kind == K::Parliament || kind == K::Citadel || kind == K::Barracks {
        let outer = if kind == K::Citadel {
            regular_poly(6.0, s * 0.82, angle_rad, cx, cy)
        } else {
            u_shape_poly(s * 1.28, s * 1.02, 0.28, 0.34, angle_rad, cx, cy)
        };
        pp.push_part(&outer, Role::Main, 3, 2, None);
        if kind == K::Palace || kind == K::Citadel {
            pp.push_part(&rect_poly(s * 0.42, s * 0.42, angle_rad, cx, cy), Role::Tower, 4, 3, None);
        }
    } else if kind == K::Park || kind == K::Garden {
        pp.push_part(&ellipse_poly(s * 0.9, s * 0.68, 14.0, angle_rad, cx, cy), Role::Courtyard, 1, 0, None);
    } else if kind == K::Mill || kind == K::PaperMill {
        let is_watermill = kind == K::PaperMill
            || !ctx.local_river_runs.is_empty()
            || ctx.settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::RiverCrossing);
        if is_watermill {
            // Watermill / Paper mill: stone plinth + millhouse/drying loft + narrow side millrace channel
            pp.push_part(&rect_poly(s * 1.08, s * 0.78, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            let race_off = at(0.0, s * 0.24);
            pp.push_part(
                &rect_poly(s * 1.15, fmg_js::max(3.5, s * 0.18), angle_rad, race_off[0], race_off[1]),
                Role::Water,
                1,
                0,
                None,
            );
            let house_off = at(0.0, -s * 0.10);
            pp.push_part(&rect_poly(s * 0.86, s * 0.44, angle_rad, house_off[0], house_off[1]), Role::Main, 3, 1, None);
        } else {
            // Windmill: raised circular plinth + tall octagonal tower
            pp.push_part(&regular_poly(12.0, s * 0.56, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
            pp.push_part(&regular_poly(8.0, s * 0.34, angle_rad, cx, cy), Role::Tower, 4, 2, None);
        }
    } else if kind == K::Bakery {
        // Communal bakehouse: masonry hall with isolated domed hearth oven
        pp.push_part(&rect_poly(s * 0.96, s * 0.70, angle_rad, cx, cy), Role::Main, 2, 1, None);
        let oven_off = at(s * 0.22, 0.0);
        pp.push_part(&regular_poly(10.0, s * 0.24, angle_rad, oven_off[0], oven_off[1]), Role::Dome, 3, 3, None);
    } else if kind == K::Brewery {
        // Brewhouse / winery / sake kura: U- or L-shaped complex around a loading court
        pp.push_part(&u_shape_poly(s * 1.14, s * 0.88, 0.30, 0.34, angle_rad, cx, cy), Role::Main, 3, 1, None);
        let vat_off = at(0.0, -s * 0.14);
        pp.push_part(&rect_poly(s * 0.42, s * 0.28, angle_rad, vat_off[0], vat_off[1]), Role::Courtyard, 1, 0, None);
    } else if kind == K::Smithy {
        // Forge & smithy: compacted working plinth + forge hall + chimney stack
        pp.push_part(&rect_poly(s * 1.02, s * 0.78, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        pp.push_part(&rect_poly(s * 0.84, s * 0.54, angle_rad, cx, cy), Role::Main, 2, 2, None);
        let stack_off = at(-s * 0.24, 0.0);
        pp.push_part(&rect_poly(s * 0.22, s * 0.22, angle_rad, stack_off[0], stack_off[1]), Role::Tower, 4, 3, None);
    } else if kind == K::Tannery {
        // Tannery: working yard plinth + twin sunken lime/bark soaking vats + long beam-house/drying loft
        pp.push_part(&rect_poly(s * 1.16, s * 0.86, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        let vat_a = at(-s * 0.22, s * 0.20);
        let vat_b = at(s * 0.22, s * 0.20);
        pp.push_part(&rect_poly(s * 0.34, s * 0.20, angle_rad, vat_a[0], vat_a[1]), Role::Water, 1, 0, None);
        pp.push_part(&rect_poly(s * 0.34, s * 0.20, angle_rad, vat_b[0], vat_b[1]), Role::Water, 1, 0, None);
        let loft_off = at(0.0, -s * 0.18);
        pp.push_part(&rect_poly(s * 1.02, s * 0.34, angle_rad, loft_off[0], loft_off[1]), Role::Main, 3, 2, None);
    } else if kind == K::Kiln {
        // Pottery/brick/tile kilns: working yard + twin circular updraft kilns (or climbing dragon kiln) + drying shed
        pp.push_part(&rect_poly(s * 1.14, s * 0.86, angle_rad, cx, cy), Role::Plinth, 1, 0, None);
        if style == St::EastAsian {
            let drag_off = at(0.0, s * 0.18);
            pp.push_part(&rect_poly(s * 0.96, s * 0.24, angle_rad, drag_off[0], drag_off[1]), Role::Main, 3, 3, None);
        } else {
            let k_a = at(-s * 0.22, s * 0.18);
            let k_b = at(s * 0.22, s * 0.18);
            pp.push_part(&regular_poly(10.0, s * 0.19, angle_rad, k_a[0], k_a[1]), Role::Dome, 3, 3, None);
            pp.push_part(&regular_poly(10.0, s * 0.19, angle_rad, k_b[0], k_b[1]), Role::Dome, 3, 3, None);
        }
        let shed_off = at(0.0, -s * 0.20);
        pp.push_part(&rect_poly(s * 0.92, s * 0.28, angle_rad, shed_off[0], shed_off[1]), Role::Wing, 2, 1, None);
    } else if kind == K::Bathhouse || kind == K::Waterworks {
        pp.push_part(&rect_poly(s * 1.05, s * 0.85, angle_rad, cx, cy), Role::Main, 2, 1, None);
        pp.push_part(&rect_poly(s * 0.55, s * 0.4, angle_rad, cx, cy), Role::Water, 1, 0, None);
    } else if kind == K::ArcaneSpire {
        pp.push_part(&regular_poly(8.0, s * 0.58, angle_rad, cx, cy), Role::Plinth, 2, 1, None);
        pp.push_part(&regular_poly(8.0, s * 0.3, angle_rad, cx, cy), Role::Tower, 4, 3, None);
    } else if style == St::SubterraneanHold && (kind == K::Manufactory || kind == K::Armory || kind == K::Treasury) {
        pp.push_part(&rect_poly(s * 0.95, s * 0.72, angle_rad, cx, cy), Role::Subterranean, 2, 2, None);
    } else if style == St::SylvanCanopy || style == St::LivingFlora {
        // Octagonal canopy-deck hall / open-air bough market
        let use_courtyard = kind == K::Caravanserai || kind == K::Market || kind == K::University;
        let outer = regular_poly(8.0, s * 0.72, angle_rad + PI / 8.0, cx, cy);
        if use_courtyard {
            let inner = inset_poly(&outer, 0.48, Some([cx, cy]));
            pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
        } else {
            pp.push_part(&outer, Role::Main, 2, 1, None);
            pp.push_part(&regular_poly(8.0, s * 0.28, angle_rad, cx, cy), Role::Dome, 3, 2, None);
        }
    } else {
        // Market, caravanserai, guildhall, town-hall, bank, university, warehouse, etc.
        let use_courtyard = kind == K::Caravanserai || kind == K::Market || kind == K::University;
        if use_courtyard {
            let outer = rect_poly(s * 1.15, s * 0.92, angle_rad, cx, cy);
            let inner = inset_poly(&outer, 0.48, Some([cx, cy]));
            pp.push_part(&outer, Role::Main, 2, 1, Some(&inner));
        } else {
            pp.push_part(&rect_poly(s * 0.95, s * 0.68, angle_rad, cx, cy), Role::Main, 2, 1, None);
        }
    }
    if pp.parts.is_empty() {
        pp.push_part(&rect_poly(s * 0.85, s * 0.65, angle_rad, cx, cy), Role::Main, 2, 1, None);
    }
}
