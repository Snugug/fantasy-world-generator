//! River spatial tree builders and river metadata precomputation mirroring
//! `buildRiverSpatialItems` and `buildRiverMetaIndex`.

use super::bbox_index::{IndexedItem, StaticBBoxIndex};
use super::geom::{haversine_distance_meters, point_to_segment_dist_sq, polyline_length_meters};
use super::types::{get_river_peak_width_meters, HitRiverMeta, HitRiverMouthKind};
use crate::core::{rad_to_deg, River, WaterbodyKind, WorldState};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug)]
pub struct RiverSegmentRef {
    pub river_idx: u32,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct RiverPolyRef {
    pub river_idx: u32,
    pub poly_idx: u32,
}

fn push_river_segments(out: &mut Vec<IndexedItem<RiverSegmentRef>>, river_idx: u32, coords: &[f32]) {
    let mut i = 0;
    while i + 3 < coords.len() {
        let ax = coords[i] as f64;
        let ay = coords[i + 1] as f64;
        let bx = coords[i + 2] as f64;
        let by = coords[i + 3] as f64;
        out.push(IndexedItem {
            min_x: ax.min(bx),
            min_y: ay.min(by),
            max_x: ax.max(bx),
            max_y: ay.max(by),
            value: RiverSegmentRef { river_idx, ax, ay, bx, by },
        });
        i += 2;
    }
}

pub fn build_river_spatial_trees(
    rivers: &[River],
) -> (StaticBBoxIndex<RiverSegmentRef>, StaticBBoxIndex<RiverPolyRef>) {
    let mut seg_items = Vec::new();
    let mut poly_items = Vec::new();
    for (r_idx, river) in rivers.iter().enumerate() {
        let r_u32 = r_idx as u32;
        push_river_segments(&mut seg_items, r_u32, river.coordinates.as_slice());
        for ch in river.channels.as_deref().unwrap_or(&[]) {
            push_river_segments(&mut seg_items, r_u32, ch.coordinates.as_slice());
        }
        for (p_idx, poly) in river.water_polygons.as_deref().unwrap_or(&[]).iter().enumerate() {
            let ring = poly.outer_ring.as_slice();
            if ring.len() < 6 {
                continue;
            }
            let (mut min_x, mut min_y, mut max_x, mut max_y) =
                (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
            let mut k = 0;
            while k + 1 < ring.len() {
                let x = ring[k] as f64;
                let y = ring[k + 1] as f64;
                if x < min_x { min_x = x; }
                if y < min_y { min_y = y; }
                if x > max_x { max_x = x; }
                if y > max_y { max_y = y; }
                k += 2;
            }
            poly_items.push(IndexedItem {
                min_x,
                min_y,
                max_x,
                max_y,
                value: RiverPolyRef { river_idx: r_u32, poly_idx: p_idx as u32 },
            });
        }
    }
    (StaticBBoxIndex::build(seg_items), StaticBBoxIndex::build(poly_items))
}

/// What a river's mouth is looked up in: rivers and waterbody kinds by id, the tree of river
/// segments, and how near another river's segment its last vertex must lie to join it.
struct MouthLookups<'a> {
    river_by_id: &'a HashMap<u32, usize>,
    waterbody_kind_by_id: &'a HashMap<u32, WaterbodyKind>,
    river_segment_tree: &'a StaticBBoxIndex<RiverSegmentRef>,
    confluence_tol_deg: f64,
    confluence_tol_sq: f64,
}

fn resolve_river_mouth(
    state: &WorldState,
    river: &River,
    lookups: &MouthLookups<'_>,
    tributary_counts: &mut HashMap<u32, u32>,
) -> (HitRiverMouthKind, Option<String>) {
    let MouthLookups { river_by_id, waterbody_kind_by_id, river_segment_tree, confluence_tol_deg, confluence_tol_sq } = *lookups;
    if river.mouth_waterbody_id >= 0 {
        let kind = waterbody_kind_by_id
            .get(&(river.mouth_waterbody_id as u32))
            .copied()
            .unwrap_or(WaterbodyKind::Ocean);
        return (kind.into(), None);
    }
    if let Some(pid) = river.parent_river_id {
        if let Some(&p_idx) = river_by_id.get(&pid) {
            let parent = &state.rivers[p_idx];
            *tributary_counts.entry(parent.id).or_insert(0) += 1;
            return (HitRiverMouthKind::Confluence, Some(parent.name.clone()));
        }
    }
    let coords = river.coordinates.as_slice();
    if coords.len() >= 2 {
        let end_lon = coords[coords.len() - 2] as f64;
        let end_lat = coords[coords.len() - 1] as f64;
        let mut best_target: Option<usize> = None;
        let mut best_dist_sq = confluence_tol_sq;
        river_segment_tree.search_each(
            end_lon - confluence_tol_deg,
            end_lat - confluence_tol_deg,
            end_lon + confluence_tol_deg,
            end_lat + confluence_tol_deg,
            |seg| {
                let target = &state.rivers[seg.river_idx as usize];
                if target.id == river.id {
                    return;
                }
                let d = point_to_segment_dist_sq(end_lon, end_lat, seg.ax, seg.ay, seg.bx, seg.by);
                if d <= best_dist_sq {
                    best_dist_sq = d;
                    best_target = Some(seg.river_idx as usize);
                }
            },
        );
        if let Some(t_idx) = best_target {
            let target = &state.rivers[t_idx];
            *tributary_counts.entry(target.id).or_insert(0) += 1;
            return (HitRiverMouthKind::Confluence, Some(target.name.clone()));
        }
    }
    (HitRiverMouthKind::Ocean, None)
}

fn closest_point_on_polyline(coords: &[f32], lon: f64, lat: f64) -> (f64, f64, f64) {
    let mut min_d2 = f64::INFINITY;
    let mut best_order = 0.0;
    let mut best_lon = lon;
    let mut best_lat = lat;
    let mut i = 0;
    while i + 3 < coords.len() {
        let (ax, ay) = (coords[i] as f64, coords[i + 1] as f64);
        let (bx, by) = (coords[i + 2] as f64, coords[i + 3] as f64);
        let (dx, dy) = (bx - ax, by - ay);
        let l2 = dx * dx + dy * dy;
        let u = if l2 > 1e-12 { (((lon - ax) * dx + (lat - ay) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        let (cx, cy) = (ax + u * dx, ay + u * dy);
        let d2 = (lon - cx) * (lon - cx) + (lat - cy) * (lat - cy);
        if d2 < min_d2 {
            min_d2 = d2;
            best_order = (i / 2) as f64 + u;
            best_lon = cx;
            best_lat = cy;
        }
        i += 2;
    }
    (best_order, best_lon, best_lat)
}

fn find_settlements_along_river(
    state: &WorldState,
    coords: &[f32],
    settlement_tree: &StaticBBoxIndex<u32>,
    corridor_pad_lat: f64,
    radius_m: f64,
) -> Vec<u32> {
    let (mut min_lon, mut min_lat, mut max_lon, mut max_lat) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut i = 0;
    while i + 1 < coords.len() {
        let (x, y) = (coords[i] as f64, coords[i + 1] as f64);
        if x < min_lon { min_lon = x; }
        if y < min_lat { min_lat = y; }
        if x > max_lon { max_lon = x; }
        if y > max_lat { max_lat = y; }
        i += 2;
    }
    if !min_lon.is_finite() {
        return Vec::new();
    }
    let mut along: Vec<(u32, f64)> = Vec::new();
    settlement_tree.search_each(
        min_lon - corridor_pad_lat * 2.0,
        min_lat - corridor_pad_lat,
        max_lon + corridor_pad_lat * 2.0,
        max_lat + corridor_pad_lat,
        |&s_idx| {
            let st = &state.settlements[s_idx as usize];
            let (order, pt_lon, pt_lat) = closest_point_on_polyline(coords, st.lon, st.lat);
            if haversine_distance_meters(st.lon, st.lat, pt_lon, pt_lat, radius_m) <= 10_000.0 {
                along.push((st.id, order));
            }
        },
    );
    along.sort_by(|a, b| a.1.total_cmp(&b.1));
    along.into_iter().map(|(id, _)| id).collect()
}

pub fn build_river_meta_index(
    state: &WorldState,
    waterbody_kind_by_id: &HashMap<u32, WaterbodyKind>,
    river_segment_tree: &StaticBBoxIndex<RiverSegmentRef>,
    settlement_tree: &StaticBBoxIndex<u32>,
) -> HashMap<u32, HitRiverMeta> {
    let radius_m = state.meta.planet_radius_meters;
    let map_width_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let river_by_id: HashMap<u32, usize> =
        state.rivers.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
    let mut tributary_counts: HashMap<u32, u32> = HashMap::new();
    let corridor_pad_lat = rad_to_deg(10_000.0 / radius_m);
    let confluence_tol_deg = 0.08_f64.max(rad_to_deg(25_000.0 / radius_m));
    let confluence_tol_sq = confluence_tol_deg * confluence_tol_deg;
    let lookups =
        MouthLookups { river_by_id: &river_by_id, waterbody_kind_by_id, river_segment_tree, confluence_tol_deg, confluence_tol_sq };
    let mut out = HashMap::with_capacity(state.rivers.len());

    for river in &state.rivers {
        let len_km = polyline_length_meters(river.coordinates.as_slice(), radius_m) / 1000.0;
        let approx_width_m = get_river_peak_width_meters(river, map_width_km).round();
        let (mouth_kind, confluence_river_name) = resolve_river_mouth(state, river, &lookups, &mut tributary_counts);
        let settlement_ids = find_settlements_along_river(
            state,
            river.coordinates.as_slice(),
            settlement_tree,
            corridor_pad_lat,
            radius_m,
        );
        let channel_count = river.channels.as_ref().filter(|c| !c.is_empty()).map(|c| c.len());
        out.insert(
            river.id,
            HitRiverMeta {
                length_km: (len_km * 10.0).round() / 10.0,
                approx_width_m,
                mouth_kind,
                mouth_form: river.mouth_kind,
                confluence_river_name,
                tributary_count: 0,
                channel_count,
                settlement_ids,
            },
        );
    }

    for (id, count) in tributary_counts {
        if let Some(meta) = out.get_mut(&id) {
            meta.tributary_count = count;
        }
    }
    out
}
