//! The rail station of `buildLandmarkParts`: its building and the canopies over its platforms
//! (part of the port of packages/generator/src/city/landmarks/landmark-parts-part2.ts).

use super::build_landmark_parts_args::BuildLandmarkPartsArgs;
use super::push_part::LandmarkPartsPushPart;
use super::rail_station_building::station_building_parts;
use super::street_segment_index::{StreetSegmentIndex, LANDMARK_STREET_MARGIN_M};
use crate::core::CityLandmarkPartRole as Role;
use crate::gen::city::geom_helpers::{polygon_centroid, rect_poly, Pt};
use crate::gen::city::station_layout::{StationLayout, StationPlatformKind};
use crate::gen::city::street_networks::RailAnchorMode;

/// Pushes the station building, then the platform canopies.
pub(super) fn push_station_parts(
    args: &BuildLandmarkPartsArgs,
    mut streets: Option<&mut StreetSegmentIndex>,
    pp: &mut LandmarkPartsPushPart,
) {
    let (ctx, cx, cy, angle_rad, s) = (args.ctx, args.cx, args.cy, args.angle_rad, pp.s);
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
        for r in canopied_platforms(station, args.rail_mode, cx, cy) {
            push_platform_canopy(r, streets.as_deref_mut(), pp);
        }
    }
}

/// The passenger platforms that get a canopy: every one at a central station, else the one
/// nearest the building.
fn canopied_platforms(station: &StationLayout, rail_mode: RailAnchorMode, cx: f64, cy: f64) -> Vec<&Vec<Pt>> {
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
            let dd = crate::math::len2(c[0] - cx, c[1] - cy);
            if dd < best_d {
                best_d = dd;
                best = p;
            }
        }
        chosen = vec![best];
    }
    chosen
}

/// A canopy over the middle 45% of platform `r`, broken wherever a street bridges over the platform.
fn push_platform_canopy(r: &[Pt], streets: Option<&mut StreetSegmentIndex>, pp: &mut LandmarkPartsPushPart) {
    let e01: Pt = [r[1][0] - r[0][0], r[1][1] - r[0][1]];
    let e12: Pt = [r[2][0] - r[1][0], r[2][1] - r[1][1]];
    let len = crate::math::len2(e01[0], e01[1]);
    let wid = crate::math::len2(e12[0], e12[1]);
    if len < 20.0 || wid < 1.6 {
        return;
    }
    let c = polygon_centroid(r);
    let ang = f64::atan2(e01[1], e01[0]);
    let canopy_l = len * 0.45;
    let whole = rect_poly(canopy_l, wid - 0.8, ang, c[0], c[1]);
    let Some(streets) = streets else {
        pp.push_part(&whole, Role::Wing, 1, 2, None);
        return;
    };
    if streets.clear(std::slice::from_ref(&whole), LANDMARK_STREET_MARGIN_M / 2.0) {
        pp.push_part(&whole, Role::Wing, 1, 2, None);
        return;
    }
    // A street bridged over the platform: the canopy stops either side of it (a canopy of at
    // least 6 m each side, E).
    let ux = f64::cos(ang);
    let uy = f64::sin(ang);
    let emits = street_clear_runs(streets, c, ang, wid, canopy_l);
    // `emit(a, b)` (deferred: the street index is borrowed by `clearAt` above; emitting
    // only pushes parts, so the order of parts is unchanged).
    for (a, b) in emits {
        let s0 = f64::max(-canopy_l / 2.0, a);
        let s1 = f64::min(canopy_l / 2.0, b);
        if s1 - s0 < 6.0 {
            continue;
        }
        let m = (s0 + s1) / 2.0;
        pp.push_part(&rect_poly(s1 - s0, wid - 0.8, ang, c[0] + ux * m, c[1] + uy * m), Role::Wing, 1, 2, None);
    }
}

/// The stretches along the canopy (as offsets from its middle `c`, stepped by 1 m) that no street
/// crosses.
fn street_clear_runs(streets: &mut StreetSegmentIndex, c: Pt, ang: f64, wid: f64, canopy_l: f64) -> Vec<(f64, f64)> {
    let ux = f64::cos(ang);
    let uy = f64::sin(ang);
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
    emits
}
