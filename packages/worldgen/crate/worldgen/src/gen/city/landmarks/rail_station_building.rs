//! Rail station building siting and architectural massing (forecourt, main hall, wings, and clock tower).

use crate::core::{CityLandmarkPartRole, InstitutionScale, SettlementScaleBand};
use crate::gen::city::geom_helpers::{rect_poly, rotate_translate, Pt};
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::street_networks::RailAnchorMode;

/// Resolved position, orientation, scale, mode, and forecourt point of a rail station building.
#[derive(Clone, Debug, PartialEq)]
pub struct RailStationBuildingSite {
    pub center: Pt,
    pub angle_rad: f64,
    pub scale: InstitutionScale,
    pub mode: RailAnchorMode,
    pub forecourt: Pt,
}

/// The station building: its scale (as the landmark list gives it), size and site on the town side
/// behind the platforms, and the forecourt point in front of it where the station approach starts.
pub fn rail_station_building(ctx: &CitySiteContext) -> Option<RailStationBuildingSite> {
    let station = ctx.station.as_ref()?;
    let mode = if ctx.rail_station_mode == RailStationMode::Central {
        RailAnchorMode::Central
    } else if ctx.transit_hubs.rail_is_through {
        RailAnchorMode::Through
    } else {
        RailAnchorMode::Terminus
    };
    let b = station.building.as_ref()?;
    let scale = match ctx.scale_band {
        SettlementScaleBand::Village => InstitutionScale::Minor,
        SettlementScaleBand::Town => InstitutionScale::Standard,
        SettlementScaleBand::City => InstitutionScale::Major,
        SettlementScaleBand::Metropolis => InstitutionScale::Monumental,
    };
    Some(RailStationBuildingSite { center: b.center, angle_rad: b.angle_rad, scale, mode, forecourt: b.approach })
}

/// The station building's parts inside the building and forecourt rectangles the plan gives (core
/// rule 12). `push(pts, role, heightClass, tone)`.
pub fn station_building_parts(ctx: &CitySiteContext, push: &mut dyn FnMut(Vec<Pt>, CityLandmarkPartRole, u8, u32)) {
    let Some(b) = ctx.station.as_ref().and_then(|s| s.building.as_ref()) else { return };
    let center = b.center;
    let angle_rad = b.angle_rad;
    let length_m = b.length_m;
    let depth_m = b.depth_m;
    let forecourt_depth_m = b.forecourt_depth_m;
    let at = |x: f64, y: f64| -> Pt { rotate_translate(&[[x, y]], angle_rad, center[0], center[1])[0] };
    let p = at(0.0, depth_m / 2.0 + forecourt_depth_m / 2.0);
    push(rect_poly(length_m, forecourt_depth_m, angle_rad, p[0], p[1]), CityLandmarkPartRole::Precinct, 1, 0);
    let grand = ctx.scale_band == SettlementScaleBand::City || ctx.scale_band == SettlementScaleBand::Metropolis;
    if !grand {
        push(
            rect_poly(length_m, depth_m, angle_rad, center[0], center[1]),
            CityLandmarkPartRole::Main,
            if ctx.scale_band == SettlementScaleBand::Village { 2 } else { 3 },
            1,
        );
        return;
    }
    let pav = f64::min(length_m * 0.22, 10.0);
    push(rect_poly(length_m - 2.0 * pav, depth_m * 0.85, angle_rad, center[0], center[1]), CityLandmarkPartRole::Main, 3, 1);
    let p = at(-(length_m - pav) / 2.0, 0.0);
    push(rect_poly(pav, depth_m, angle_rad, p[0], p[1]), CityLandmarkPartRole::Wing, 3, 2);
    let p = at((length_m - pav) / 2.0, 0.0);
    push(rect_poly(pav, depth_m, angle_rad, p[0], p[1]), CityLandmarkPartRole::Wing, 3, 2);
    if ctx.scale_band == SettlementScaleBand::Metropolis {
        let t = f64::min(depth_m * 0.45, 6.0);
        let p = at(0.0, depth_m * 0.5 - t / 2.0);
        push(rect_poly(t, t, angle_rad, p[0], p[1]), CityLandmarkPartRole::Tower, 4, 3);
    }
}
