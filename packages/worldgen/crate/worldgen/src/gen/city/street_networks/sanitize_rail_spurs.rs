//! Rail-spur water sanitization (preventing unbridged freight/station tracks from stabbing over
//! rivers or forbidden far banks) and urban pond/ArtificialLake street clipping.

use super::raw_street_line::RawStreetLine;
use crate::core::{dequantize_city_meters, encode_meter_polyline, CityStreetSegment, CityStreetTier};
use crate::gen::city::cadastral_fields::point_in_poly;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::site_context::CitySiteContext;

/// A rail bridge deck: its line, and whether it is a branch (when known).
pub(crate) type BridgeDeck = (Vec<Pt>, Option<bool>);

/// Sanitizes all `CityStreetTier::RailSpur` raw lines against water and forbidden banks:
/// - Tracks on dry allowed ground stay untouched.
/// - Clean dry-river-dry crossings (`<= 280 m`, zero ocean/lake) emit an explicit `rail_bridge` deck.
/// - Tracks stabbing into water or forbidden far banks are clipped cleanly at the dry bank edge.
pub(crate) fn sanitize_rail_spurs_over_water(
    ctx: &CitySiteContext,
    raw_lines: Vec<RawStreetLine>,
) -> (Vec<RawStreetLine>, Vec<BridgeDeck>) {
    let mut bridge_decks: Vec<BridgeDeck> = Vec::new();
    let mut sanitized: Vec<RawStreetLine> = Vec::with_capacity(raw_lines.len());
    let station_fallback_wet = ctx.station.as_ref().is_some_and(|s| s.on_dry_land == Some(false));
    for item in raw_lines {
        if item.tier != CityStreetTier::RailSpur || item.pts.len() < 2 {
            sanitized.push(item);
            continue;
        }
        // Preserve core passenger station tracks on extreme micro-island fallback sites so
        // `stationTracksMinZoom` / `throatBetween` never lose their station-track contract.
        if item.freight != Some(true) && station_fallback_wet {
            sanitized.push(item);
            continue;
        }
        let mut dense: Vec<Pt> = vec![item.pts[0]];
        for w in item.pts.windows(2) {
            let l = crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
            let steps = ((l / 8.0).ceil() as usize).clamp(1, 64);
            for s in 1..=steps {
                let t = s as f64 / steps as f64;
                dense.push([w[0][0] + (w[1][0] - w[0][0]) * t, w[0][1] + (w[1][1] - w[0][1]) * t]);
            }
        }
        let dry_flags: Vec<bool> = dense.iter().map(|p| ctx.is_dry(p[0], p[1], 0.0)).collect();
        if dry_flags.iter().all(|&d| d) {
            sanitized.push(item);
            continue;
        }
        let mut i = 0usize;
        while i < dense.len() {
            if dry_flags[i] {
                let s = i;
                while i + 1 < dense.len() && dry_flags[i + 1] {
                    i += 1;
                }
                if i > s {
                    sanitized.push(RawStreetLine { pts: dense[s..=i].to_vec(), ..item.clone() });
                }
                i += 1;
            } else {
                let s = i;
                while i + 1 < dense.len() && !dry_flags[i + 1] {
                    i += 1;
                }
                if s > 0 && i + 1 < dense.len() && dry_flags[s - 1] && dry_flags[i + 1] {
                    let span_pts = dense[s - 1..=i + 1].to_vec();
                    let span_len = polyline_length(&span_pts);
                    let any_open = span_pts.iter().any(|p| ctx.is_in_ocean_or_lake(p[0], p[1]));
                    if !any_open && (6.0..=280.0).contains(&span_len) {
                        bridge_decks.push((span_pts.clone(), item.freight));
                        sanitized.push(RawStreetLine { pts: span_pts, ..item.clone() });
                    }
                }
                i += 1;
            }
        }
    }
    (sanitized, bridge_decks)
}

/// The box about each pond ring: [min x, min y, max x, max y].
fn pond_boxes(pond_rings: &[Vec<Pt>]) -> Vec<[f64; 4]> {
    pond_rings
        .iter()
        .map(|ring| {
            let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
            for p in ring {
                x0 = x0.min(p[0]);
                y0 = y0.min(p[1]);
                x1 = x1.max(p[0]);
                y1 = y1.max(p[1]);
            }
            [x0, y0, x1, y1]
        })
        .collect()
}

/// Whether a point lies in any pond.
fn in_any_pond(pond_rings: &[Vec<Pt>], boxes: &[[f64; 4]], x: f64, y: f64) -> bool {
        for (pi, ring) in pond_rings.iter().enumerate() {
            let b = boxes[pi];
            if x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && point_in_poly(x, y, ring) {
                return true;
            }
        }
        false
}

/// A street's points (`n` of them) sampled every 5 m or closer, and whether each sample is in (or next to a stretch through) a pond.
fn pond_wet_samples(st: &CityStreetSegment, n: usize, pond_rings: &[Vec<Pt>], boxes: &[[f64; 4]]) -> (Vec<Pt>, Vec<bool>) {
    let pts: Vec<Pt> = (0..n)
        .map(|i| [dequantize_city_meters(st.coords[i * 2] as f64), dequantize_city_meters(st.coords[i * 2 + 1] as f64)])
        .collect();
    let mut dense: Vec<Pt> = vec![pts[0]];
    for w in pts.windows(2) {
        let l = crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        let steps = ((l / 5.0).ceil() as usize).clamp(2, 256);
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            dense.push([w[0][0] + (w[1][0] - w[0][0]) * t, w[0][1] + (w[1][1] - w[0][1]) * t]);
        }
    }
    let mut wet: Vec<bool> = dense.iter().map(|p| in_any_pond(pond_rings, boxes, p[0], p[1])).collect();
    for k in 0..dense.len().saturating_sub(1) {
        let mx = (dense[k][0] + dense[k + 1][0]) * 0.5;
        let my = (dense[k][1] + dense[k + 1][1]) * 0.5;
        if in_any_pond(pond_rings, boxes, mx, my) {
            wet[k] = true;
            wet[k + 1] = true;
        }
    }
    (dense, wet)
}

/// Pushes the street's dry stretches of 4 m or more: the first keeps the street's id, the rest take new ones.
fn push_dry_pieces(out: &mut Vec<CityStreetSegment>, st: &CityStreetSegment, dense: &[Pt], wet: &[bool], next_id: &mut u32) {
    let mut i = 0usize;
    let mut first = true;
    while i < dense.len() {
        if wet[i] {
            i += 1;
            continue;
        }
        let s = i;
        while i + 1 < dense.len() && !wet[i + 1] {
            i += 1;
        }
        if i > s && polyline_length(&dense[s..=i]) >= 4.0 {
            let id = if first {
                first = false;
                st.id
            } else {
                let nid = *next_id;
                *next_id += 1;
                nid
            };
            out.push(CityStreetSegment {
                id,
                coords: encode_meter_polyline(&dense[s..=i]),
                ..st.clone()
            });
        }
        i += 1;
    }
}

/// Clips realized `CityStreetSegment` polylines cleanly outside any `ArtificialLake` / `Pond`
/// polygon rings so zero city streets ever slash across an urban pleasure lake or reservoir.
pub fn clip_encoded_streets_outside_ponds(streets: &mut Vec<CityStreetSegment>, pond_rings: &[Vec<Pt>]) {
    if pond_rings.is_empty() {
        return;
    }
    let boxes = pond_boxes(pond_rings);

    let mut next_id = streets.iter().map(|s| s.id).max().unwrap_or(0) + 1;
    let mut out: Vec<CityStreetSegment> = Vec::with_capacity(streets.len());
    for st in std::mem::take(streets) {
        if matches!(st.tier, CityStreetTier::Bridge | CityStreetTier::Subterranean | CityStreetTier::RailSpur) {
            out.push(st);
            continue;
        }
        let n = st.coords.len() >> 1;
        if n < 2 {
            out.push(st);
            continue;
        }
        let (dense, wet) = pond_wet_samples(&st, n, pond_rings, &boxes);
        if wet.iter().all(|&w| !w) {
            out.push(st);
            continue;
        }
        push_dry_pieces(&mut out, &st, &dense, &wet, &mut next_id);
    }
    *streets = out;
}
