//! Canonical waterfront snapping for rural `Watermill`, `TanneryDyeworks`, and `Saltworks`
//! complexes, plus truthful river proximity (`on_river`) and post-snap cell re-binding.
//!
//! Canonical orientation contract for ALL waterfront rural sites:
//!   `to_world(0, +1)` = `(-sin(orientation_rad), cos(orientation_rad))` ALWAYS points WATERWARD;
//!   `to_world(0, -1)` ALWAYS points LANDWARD (`orientation_rad = atan2(-water_nx, water_ny)`).

use super::river_bank_snapper::RiverBankSnapper;
use super::route_clearance::{compound_clear_m, RouteClearanceIndex};
use crate::core::{RuralSiteKind, WorldState};
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// Where a rural site stands once snapped to its waterfront or cleared of water and roads.
#[derive(Clone, Copy, Debug)]
pub struct ResolvedSiteCoords {
    /// The nearest dry cell to the resolved point.
    pub cell: u32,
    pub lon: f64,
    pub lat: f64,
    /// The waterward orientation of a waterfront site.
    pub waterfront_orient: Option<f64>,
    pub on_river: bool,
    /// Whether a waterfront site stands on the coast (`None` away from the water).
    pub on_coast: Option<bool>,
}

#[derive(Clone, Copy, Debug)]
pub struct WaterfrontSnap {
    pub lon: f64,
    pub lat: f64,
    pub orientation_rad: f64,
    pub on_coast: bool,
    pub on_river: bool,
}

/// Converts a unit waterward vector `(wx, wy)` in meter space into canonical `orientation_rad`
/// so that local `+y` (`(-sin a, cos a)`) aligns identically with `(wx, wy)`.
#[inline]
pub fn waterward_orientation(wx: f64, wy: f64) -> f64 {
    (-wx).atan2(wy)
}

/// True when the site center AND its dry landward compound core sit on rendered dry land
/// (not inside ocean, lakes, gravel bars, or any river polygon / channel).
pub(crate) fn waterfront_footprint_is_dry(state: &WorldState, river_idx: &RiverCrossingIndex, footprint: &WaterfrontFootprint<'_>) -> bool {
    let dry_idx = get_rendered_dry_land_index(state);
    waterfront_footprint_is_dry_with(&dry_idx, river_idx, footprint)
}

/// A waterfront site's footprint: its centre, the way it faces, the points of its compound
/// (in metres about the centre, before turning), and the metres in a degree there.
pub(crate) struct WaterfrontFootprint<'a> {
    pub(crate) lon: f64,
    pub(crate) lat: f64,
    pub(crate) orientation_rad: f64,
    pub(crate) probes_local: &'a [[f64; 2]],
    pub(crate) m_lon: f64,
    pub(crate) m_lat: f64,
}

pub(super) fn waterfront_footprint_is_dry_with(
    dry_idx: &RenderedDryLandIndex,
    river_idx: &RiverCrossingIndex,
    footprint: &WaterfrontFootprint<'_>,
) -> bool {
    let WaterfrontFootprint { lon, lat, orientation_rad, probes_local, m_lon, m_lat } = *footprint;
    let cos_a = orientation_rad.cos();
    let sin_a = orientation_rad.sin();
    for &[lx, ly] in probes_local {
        let dx = lx * cos_a - ly * sin_a;
        let dy = lx * sin_a + ly * cos_a;
        let px = lon + dx / m_lon;
        let py = lat + dy / m_lat;
        if !dry_idx.is_dry_land(px, py) {
            return false;
        }
        if river_idx.query_river_water(px, py, 3.0, 8.0).is_some() {
            return false;
        }
    }
    true
}

/// Probes outward along unit normal `(nx, ny)` from a river centerline point `(rx, ry)` to find
/// the exact rendered dry bank edge (no arbitrary 260 m cap!), then steps `setback_m` inland.
#[allow(clippy::too_many_arguments)]
pub(super) fn probe_exact_river_bank(
    dry_idx: &RenderedDryLandIndex,
    river_idx: &RiverCrossingIndex,
    rx: f64,
    ry: f64,
    nx: f64,
    ny: f64,
    initial_half_w: f64,
    setback_m: f64,
    m_lon: f64,
    m_lat: f64,
) -> Option<(f64, f64)> {
    let is_wet = |d: f64| -> bool {
        let px = rx + (nx * d) / m_lon;
        let py = ry + (ny * d) / m_lat;
        !dry_idx.is_dry_land(px, py) || river_idx.query_river_water(px, py, 1.0, 8.0).is_some()
    };

    let mut d = (initial_half_w * 0.65).max(4.0);
    let max_probe = (initial_half_w * 2.5 + 360.0).min(1200.0);
    // Find first dry point outside the exact rendered bank polygon/channel.
    let mut lo_wet = 0.0;
    let mut hi_dry: Option<f64> = None;
    while d <= max_probe {
        if !is_wet(d) {
            hi_dry = Some(d);
            break;
        }
        lo_wet = d;
        d += 14.0;
    }
    let mut hi = hi_dry?;
    let mut lo = lo_wet;
    for _ in 0..5 {
        let mid = (lo + hi) * 0.5;
        if is_wet(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let bank_edge_d = hi;
    let center_d = bank_edge_d + setback_m;
    Some((rx + (nx * center_d) / m_lon, ry + (ny * center_d) / m_lat))
}

/// Snaps a `Watermill` (strict flowing reach `8..=95 m`, non-estuary, non-waterfall) or
/// `TanneryDyeworks` (`<= 220 m` flowing reach) onto an exact rendered dry riverbank, oriented
/// with `+y` pointing directly riverward and clear of passing highways & junctions.
pub fn snap_to_flowing_river_bank(
    state: &WorldState,
    routes: &RouteClearanceIndex,
    lon: f64,
    lat: f64,
    max_dist_m: f64,
    is_watermill: bool,
) -> Option<WaterfrontSnap> {
    let river_idx = get_river_crossing_index(state);
    if !river_idx.bbox_has_hydro([lon, lat], [lon, lat], max_dist_m) {
        return None;
    }
    let dry_idx = get_rendered_dry_land_index(state);
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let m_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
    let m_lon = m_lat * f64::cos(lat * DEG_TO_RAD).max(0.15);
    let clear_m = compound_clear_m(if is_watermill { RuralSiteKind::Watermill } else { RuralSiteKind::TanneryDyeworks });
    let setback_m = if is_watermill { 44.0 } else { 48.0 };
    let max_w_m = if is_watermill { 95.0 } else { 220.0 };
    let min_q = if is_watermill { 10.0 } else { 4.0 };
    let footprint_probes: &'static [[f64; 2]] = if is_watermill {
        &[[0.0, 0.0], [0.0, 14.0], [-28.0, -28.0], [32.0, -28.0], [-48.0, -86.0], [48.0, -86.0]]
    } else {
        &[[0.0, 0.0], [-45.0, -10.0], [45.0, -10.0], [-52.0, -45.0], [52.0, -45.0], [0.0, -68.0]]
    };

    let mut snapper = RiverBankSnapper {
        state,
        routes,
        river_idx: &river_idx,
        dry_idx: &dry_idx,
        lon,
        lat,
        max_dist_m,
        is_watermill,
        map_width_km,
        m_lat,
        m_lon,
        clear_m,
        setback_m,
        max_w_m,
        min_q,
        footprint_probes,
        best: None,
    };

    snapper.scan_rivers();
    snapper.best.map(|(_, s)| s)
}
