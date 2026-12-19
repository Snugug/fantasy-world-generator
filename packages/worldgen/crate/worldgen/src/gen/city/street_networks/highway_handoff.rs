//! Post-`urban_pad` regional highway handoff splicer: guarantees EVERY regional `Land` route
//! crossing a settlement's realized `urban-pad` ring meets a continuous, dry urban arterial
//! (with `14 m` outward overlap along `road.pts`), eliminating severed highway gaps outside
//! city walls and moats!

use super::highway_handoff_probes::{
    collect_pad_crossing_roads, find_dry_elbow, is_handoff_street, nearest_urban_street_snap, pt_ok_dry,
    walk_along_road_dry,
};
use super::raw_street_line::{RawStreetLine, StreetNetworkResult};
use crate::core::{
    dequantize_city_meters, encode_meter_polyline, CityStreetSegment, CityStreetTier, CityWaterArea, CityWaterKind,
};
use crate::gen::city::geom_helpers::{
    dist_point_to_segment_sq, point_in_poly, polyline_length, ring_bbox, segment_intersection, Pt,
};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// Where the handoffs are spliced: the site, its ponds and the urban pad's ring.
struct HandoffSite<'h, 'c> {
    ctx: &'h CitySiteContext<'c>,
    ponds: &'h [Vec<Pt>],
    pad_poly: &'h [Pt],
}

/// The pond rings of the water areas, in meters.
fn decode_ponds(water_areas: &[CityWaterArea]) -> Vec<Vec<Pt>> {
    water_areas
    .iter()
    .filter(|wa| wa.kind == CityWaterKind::Pond && wa.ring.len() >= 6)
    .map(|wa| {
        let n = wa.ring.len() >> 1;
        (0..n)
            .map(|i| [dequantize_city_meters(wa.ring[i * 2] as f64), dequantize_city_meters(wa.ring[i * 2 + 1] as f64)])
            .collect()
    })
        .collect()
}

/// The streets a highway may hand off onto, with their points in meters.
fn decode_handoff_streets(streets: &StreetNetworkResult) -> Vec<(CityStreetTier, Vec<Pt>)> {
    streets
    .streets
    .iter()
    .filter(|s| is_handoff_street(s.tier) && s.coords.len() >= 4)
    .map(|s| {
        let n = s.coords.len() >> 1;
        let pts: Vec<Pt> = (0..n)
            .map(|i| [dequantize_city_meters(s.coords[i * 2] as f64), dequantize_city_meters(s.coords[i * 2 + 1] as f64)])
            .collect();
        (s.tier, pts)
    })
        .collect()
}

/// Where road segment a–b crosses the pad's ring: (t along the segment, point), each crossing once.
fn pad_hits(a: Pt, b: Pt, pad_poly: &[Pt]) -> Vec<(f64, Pt)> {
    let pn = pad_poly.len();
    let mut hits: Vec<(f64, Pt)> = Vec::new();
    for pi in 0..pn {
        let (pa, pb) = (pad_poly[pi], pad_poly[(pi + 1) % pn]);
        if let Some(hit) = segment_intersection(a[0], a[1], b[0], b[1], pa[0], pa[1], pb[0], pb[1]) {
            if !hits.iter().any(|(ht, _)| (ht - hit.t).abs() < 1e-4) {
                hits.push((hit.t, [hit.x, hit.y]));
            }
        }
    }
    hits
}

/// The way in from the pad crossing: along the road until it meets an urban street, else snapped (or elbowed) onto the nearest.
fn splice_inward(site: &HandoffSite, decoded: &[(CityStreetTier, Vec<Pt>)], in_trace: &[Pt], p_hull: Pt) -> Vec<Pt> {
    let (ctx, ponds) = (site.ctx, site.ponds);
    let mut spliced_in: Vec<Pt> = vec![p_hull];
    let mut joined = false;
    for &q in in_trace.iter().skip(1) {
        spliced_in.push(q);
        let (dq, direct_q, _) = nearest_urban_street_snap(ctx, ponds, decoded, q, 60.0);
        if dq <= 10.0 {
            if let Some(snap) = direct_q {
                spliced_in.push(snap);
            }
            joined = true;
            break;
        }
    }
    if !joined {
        let tail_in = *spliced_in.last().unwrap();
        let (_, direct_t, any_t) = nearest_urban_street_snap(ctx, ponds, decoded, tail_in, 780.0);
        if let Some(snap) = direct_t {
            spliced_in.push(snap);
        } else if let Some(snap) = any_t {
            if let Some(wp) = find_dry_elbow(ctx, ponds, tail_in, snap) {
                spliced_in.push(wp);
                spliced_in.push(snap);
            }
        } else {
            let (_, direct_h, any_h) = nearest_urban_street_snap(ctx, ponds, decoded, p_hull, 780.0);
            if let Some(snap) = direct_h {
                spliced_in = vec![p_hull, snap];
            } else if let Some(snap) = any_h {
                if let Some(wp) = find_dry_elbow(ctx, ponds, p_hull, snap) {
                    spliced_in = vec![p_hull, wp, snap];
                }
            }
        }
    }
    spliced_in
}

/// The outward tail (reversed) and the way in as one polyline, without points closer than 0.5 m to the one before.
fn join_handoff(out_tail: &[Pt], spliced_in: &[Pt]) -> Vec<Pt> {
    let mut full: Vec<Pt> = Vec::with_capacity(out_tail.len() + spliced_in.len());
    for &p in out_tail.iter().rev() {
        if full.last().is_none_or(|l| crate::math::len2(l[0] - p[0], l[1] - p[1]) >= 0.5) {
            full.push(p);
        }
    }
    for &p in spliced_in.iter().skip(1) {
        if full.last().is_none_or(|l| crate::math::len2(l[0] - p[0], l[1] - p[1]) >= 0.5) {
            full.push(p);
        }
    }
    full
}

/// The connector for the pad crossing at `p_hull` on road segment `si` (unit direction `u`), unless the road
/// already overlaps an urban street there or no dry connector of 4 m or more can be made.
fn handoff_at(site: &HandoffSite, decoded: &[(CityStreetTier, Vec<Pt>)], pts: &[Pt], si: usize, p_hull: Pt, u: Pt) -> Option<Vec<Pt>> {
    let (ctx, ponds, pad_poly) = (site.ctx, site.ponds, site.pad_poly);
    let [ux, uy] = u;
    if !pt_ok_dry(ctx, ponds, p_hull) {
        return None;
    }
    let fwd_in = point_in_poly(p_hull[0] + ux * 2.0, p_hull[1] + uy * 2.0, pad_poly);
    let bwd_in = point_in_poly(p_hull[0] - ux * 2.0, p_hull[1] - uy * 2.0, pad_poly);
    if fwd_in == bwd_in {
        return None;
    }
    let out_forward = !fwd_in;
    let out_tail = walk_along_road_dry(ctx, ponds, pts, si, p_hull, out_forward, 14.0);
    let in_trace = walk_along_road_dry(ctx, ponds, pts, si, p_hull, !out_forward, ctx.base_radius_m * 0.95);

    let (d_hull, _, _) = nearest_urban_street_snap(ctx, ponds, decoded, p_hull, 640.0);
    let out_tip = *out_tail.last().unwrap();
    let already_overlaps = d_hull <= 6.0
        && decoded.iter().any(|(_, sp)| {
            sp.windows(2)
                .any(|w| dist_point_to_segment_sq(out_tip[0], out_tip[1], w[0][0], w[0][1], w[1][0], w[1][1]) <= 64.0)
        });
    if already_overlaps {
        return None;
    }

    let spliced_in = splice_inward(site, decoded, &in_trace, p_hull);
    let full = join_handoff(&out_tail, &spliced_in);
    if full.len() < 2 || polyline_length(&full) < 4.0 {
        return None;
    }
    Some(full)
}

/// Splices a dry urban arterial connector from the nearest realized urban street out along each
/// incoming regional `Land` route to its exact `pad_poly` crossing + `14 m` outward overlap.
pub fn splice_regional_highway_handoffs(
    ctx: &CitySiteContext,
    profile: &CityStyleProfile,
    pad_poly: &[Pt],
    water_areas: &[CityWaterArea],
    streets: &mut StreetNetworkResult,
) {
    if pad_poly.len() < 3 {
        return;
    }
    let ponds = decode_ponds(water_areas);

    let mut decoded = decode_handoff_streets(streets);

    let roads = collect_pad_crossing_roads(ctx, pad_poly);
    let mut next_id = streets.streets.iter().map(|s| s.id).max().unwrap_or(0) + 1;
    let [pbx0, pby0, pbx1, pby1] = ring_bbox(pad_poly);
    let site = HandoffSite { ctx, ponds: &ponds, pad_poly };

    for (pts, road_w) in roads {
        let art_w = f64::max(road_w, profile.arterial_width_m * 0.85);
        for si in 0..pts.len().saturating_sub(1) {
            let (a, b) = (pts[si], pts[si + 1]);
            if a[0].max(b[0]) < pbx0 || a[0].min(b[0]) > pbx1 || a[1].max(b[1]) < pby0 || a[1].min(b[1]) > pby1 {
                continue;
            }
            let mut hits = pad_hits(a, b, pad_poly);
            if hits.is_empty() {
                continue;
            }
            hits.sort_by(|x, y| x.0.total_cmp(&y.0));
            let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]).max(1e-4);
            let (ux, uy) = ((b[0] - a[0]) / seg_len, (b[1] - a[1]) / seg_len);
            for (_, p_hull) in hits {
                let Some(full) = handoff_at(&site, &decoded, &pts, si, p_hull, [ux, uy]) else {
                    continue;
                };
                decoded.push((CityStreetTier::Arterial, full.clone()));
                streets.raw_lines.push(RawStreetLine {
                    tier: CityStreetTier::Arterial,
                    pts: full.clone(),
                    width_m: art_w,
                    freight: None,
                    rail_crossing: None,
                    carries: None,
                });
                streets.streets.push(CityStreetSegment {
                    id: next_id,
                    tier: CityStreetTier::Arterial,
                    coords: encode_meter_polyline(&full),
                    width_meters: art_w,
                    min_zoom: 7,
                    rail_crossing: None,
                    freight: None,
                    rail_bridge: None,
                });
                next_id += 1;
            }
        }
    }
}
