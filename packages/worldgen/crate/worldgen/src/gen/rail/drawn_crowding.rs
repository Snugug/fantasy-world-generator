//! Port of packages/generator/src/rail/drawn-crowding.ts.
//!
//! Stations crowded by drawn track, bad line ends, and capitals left apart.

use super::drawn_far_round::rail_links_of;
use super::drawn_readings::{coordinate_meters, keep_settlements_by_id, settlement_of, settlements_by_id, DrawnReadings, IdSet};
use crate::core::{AdministrativeTier, Route, WorldState};
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use fmg_js::collections::{js_map, js_set, JsSet};
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

fn rail_km_from(links: &FxHashMap<i32, Vec<(i32, f64)>>, from: i32) -> FxHashMap<i32, f64> {
    let mut best: FxHashMap<i32, f64> = FxHashMap::default();
    best.insert(from, 0.0);
    let mut heap = MinHeap::new();
    heap.push(from as u32, 0.0);
    while heap.size() > 0 {
        let (u, _) = heap.pop().unwrap();
        let u = u as i32;
        let d = best[&u];
        if let Some(list) = links.get(&u) {
            for &(v, km) in list {
                if best.get(&v).copied().unwrap_or(f64::INFINITY) > d + km {
                    best.insert(v, d + km);
                    heap.push(v as u32, d + km);
                }
            }
        }
    }
    best
}

/// Stations around which there is more track than the stations there and their own tracks need: within
/// `radiusKm`, more than `limit` times the rail tree joining the stations inside plus `radiusKm` per
/// track (at least two), keyed `crowd:station`. Track of routes `skip` leaves out is not counted. The
/// reading the rail tests make (rail-geometry.ts junctionTrackDensity).
pub fn drawn_crowded(
    state: &WorldState,
    rail: &[&Route],
    radius_km: f64,
    limit: f64,
    skip: impl Fn(&Route) -> bool,
    mut kept: Option<&mut DrawnReadings>,
) -> JsSet<String> {
    let rk = state.meta.planet_radius_meters / 1000.0;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let radius_m = state.meta.planet_radius_meters;
    let mut tracks_at: FxHashMap<i32, f64> = FxHashMap::default();
    for r in rail {
        for id in [r.from_settlement_id, r.to_settlement_id] {
            *tracks_at.entry(id).or_insert(0.0) += 1.0;
        }
    }
    let mut ids: Vec<i32> = tracks_at.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut ids, |a, b| a as f64 - b as f64);
    let mut cache: FxHashMap<i32, FxHashMap<i32, f64>> = FxHashMap::default();
    let mut links: Option<FxHashMap<i32, Vec<(i32, f64)>>> = None;
    let shared = |r: &Route, i: usize| -> bool {
        r.shared_spans.as_ref().is_some_and(|sp| {
            sp.iter().any(|&[a, b]| i >= a.min(b) as usize && i < a.max(b) as usize)
        })
    };
    // Each counted route's box (lon, lat): a route whose box lies clear of a station's circle has no track in it.
    let counted: Vec<&Route> = rail.iter().copied().filter(|r| !skip(r)).collect();
    let mut boxes = vec![0.0f64; counted.len() * 4];
    for (k, r) in counted.iter().enumerate() {
        let mut min_lon = f64::INFINITY;
        let mut max_lon = f64::NEG_INFINITY;
        let mut min_lat = f64::INFINITY;
        let mut max_lat = f64::NEG_INFINITY;
        let cs: &[f32] = &r.coordinates;
        let mut i = 0;
        while i + 1 < cs.len() {
            let x = cs[i] as f64;
            let y = cs[i + 1] as f64;
            if x < min_lon {
                min_lon = x;
            }
            if x > max_lon {
                max_lon = x;
            }
            if y < min_lat {
                min_lat = y;
            }
            if y > max_lat {
                max_lat = y;
            }
            i += 2;
        }
        boxes[k * 4] = min_lon;
        boxes[k * 4 + 1] = max_lon;
        boxes[k * 4 + 2] = min_lat;
        boxes[k * 4 + 3] = max_lat;
    }
    // Clear by a margin, so no piece left out could have counted.
    let reach_km = radius_km * 1.01 + 1.0;
    let mut out: JsSet<String> = js_set();
    for &cid in &ids {
        let c = settlement_of(state, &by_id, cid as i64);
        let cos = det_cos((c.lat * PI) / 180.0);
        let xy = |lon: f64, lat: f64| -> [f64; 2] { [(((lon - c.lon) * PI) / 180.0) * rk * cos, (((lat - c.lat) * PI) / 180.0) * rk] };
        let inside: Vec<i32> = ids
            .iter()
            .copied()
            .filter(|&id| {
                let s = settlement_of(state, &by_id, id as i64);
                let p = xy(s.lon, s.lat);
                (p[0] * p[0] + p[1] * p[1]).sqrt() <= radius_km
            })
            .collect();
        let mut track = 0.0;
        for (k, r) in counted.iter().enumerate() {
            {
                let lo = xy(boxes[k * 4], boxes[k * 4 + 2]);
                let hi = xy(boxes[k * 4 + 1], boxes[k * 4 + 3]);
                let gap_x = if lo[0] > 0.0 {
                    lo[0]
                } else if hi[0] < 0.0 {
                    -hi[0]
                } else {
                    0.0
                };
                let gap_y = if lo[1] > 0.0 {
                    lo[1]
                } else if hi[1] < 0.0 {
                    -hi[1]
                } else {
                    0.0
                };
                if gap_x > reach_km || gap_y > reach_km || gap_x * gap_x + gap_y * gap_y > reach_km * reach_km {
                    continue;
                }
            }
            let co: &[f32] = &r.coordinates;
            let mut i = 0;
            while i + 3 < co.len() {
                if shared(r, i / 2) {
                    i += 2;
                    continue;
                }
                let a = xy(co[i] as f64, co[i + 1] as f64);
                let b = xy(co[i + 2] as f64, co[i + 3] as f64);
                i += 2;
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let qa = dx * dx + dy * dy;
                if qa < 1e-12 {
                    continue;
                }
                let qb = 2.0 * (a[0] * dx + a[1] * dy);
                let qc = a[0] * a[0] + a[1] * a[1] - radius_km * radius_km;
                let disc = qb * qb - 4.0 * qa * qc;
                if disc <= 0.0 {
                    continue;
                }
                let t0 = fmg_js::max(0.0, (-qb - disc.sqrt()) / (2.0 * qa));
                let t1 = fmg_js::min(1.0, (-qb + disc.sqrt()) / (2.0 * qa));
                if t1 > t0 {
                    track += qa.sqrt() * (t1 - t0);
                }
            }
        }
        let mut mst = 0.0;
        let mut in_tree: FxHashSet<i32> = FxHashSet::default();
        in_tree.insert(inside[0]);
        let mut best: FxHashMap<i32, f64> = FxHashMap::default();
        let mut last = inside[0];
        while in_tree.len() < inside.len() {
            if !cache.contains_key(&last) {
                if links.is_none() {
                    links = Some(rail_links_of(rail, |r| match r.length_meters {
                        Some(lm) => lm / 1000.0,
                        None => coordinate_meters(r, radius_m, kept.as_deref_mut()) / 1000.0,
                    }));
                }
                cache.insert(last, rail_km_from(links.as_ref().unwrap(), last));
            }
            let from_last = &cache[&last];
            for &id in &inside {
                if !in_tree.contains(&id) {
                    let v = fmg_js::min(
                        best.get(&id).copied().unwrap_or(f64::INFINITY),
                        from_last.get(&id).copied().unwrap_or(f64::INFINITY),
                    );
                    best.insert(id, v);
                }
            }
            let mut next: i32 = -1;
            let mut d = f64::INFINITY;
            let mut have_next = false;
            for &id in &inside {
                if !in_tree.contains(&id) && (!have_next || best[&id] < d) {
                    next = id;
                    d = best[&id];
                    have_next = true;
                }
            }
            if d.is_finite() {
                mst += d;
            }
            in_tree.insert(next);
            last = next;
        }
        if track > limit * (mst + radius_km * fmg_js::max(2.0, tracks_at[&cid])) + 1e-6 {
            out.insert(format!("crowd:{cid}"));
        }
    }
    keep_settlements_by_id(kept, by_id);
    out
}

/// Ends of lines at a place a line may not end at (not a capital, provincial seat, bulk exporter or port town), keyed `end:station`.
pub fn drawn_bad_ends(
    state: &WorldState,
    rail: &[&Route],
    ports: &impl IdSet,
    exporters: &impl IdSet,
    bulk_line_stations: &impl IdSet,
) -> JsSet<String> {
    let by_id = settlements_by_id(state, None);
    let mut count: JsMap<i32, u32> = js_map();
    for r in rail {
        for id in [r.from_settlement_id, r.to_settlement_id] {
            *count.entry(id).or_insert(0) += 1;
        }
    }
    let mut out: JsSet<String> = js_set();
    for (&id, &n) in count.iter() {
        if n != 1 {
            continue;
        }
        let s = settlement_of(state, &by_id, id as i64);
        let ok = s.administrative_tier == AdministrativeTier::Capital
            || s.administrative_tier == AdministrativeTier::Provincial
            || exporters.has(id as i64)
            || (ports.has(id as i64) && (s.administrative_tier != AdministrativeTier::None || bulk_line_stations.has(id as i64)));
        if !ok {
            out.insert(format!("end:{id}"));
        }
    }
    out
}

/// Capitals of bordering polities (`borders`, keyed `p:q:land` with p < q) both with rail and on different pieces of the network, keyed `apart:p~q`.
pub fn drawn_capitals_apart(state: &WorldState, rail: &[&Route], borders: &JsSet<String>, land_of: &[i32]) -> JsSet<String> {
    let mut parent: FxHashMap<i64, i64> = FxHashMap::default();
    let find = |parent: &mut FxHashMap<i64, i64>, x: i64| -> i64 {
        let mut r = x;
        while let Some(&p) = parent.get(&r) {
            if p == r {
                break;
            }
            r = p;
        }
        parent.insert(x, r);
        r
    };
    let mut stations: FxHashSet<i64> = FxHashSet::default();
    for r in rail {
        stations.insert(r.from_settlement_id as i64);
        stations.insert(r.to_settlement_id as i64);
        let a = find(&mut parent, r.from_settlement_id as i64);
        let b = find(&mut parent, r.to_settlement_id as i64);
        if a != b {
            parent.insert(a, b);
        }
    }
    let mut capital_of: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        if s.administrative_tier == AdministrativeTier::Capital {
            capital_of.insert(s.polity_id, i);
        }
    }
    let capital = |p: f64| -> Option<&crate::core::Settlement> {
        if p >= 0.0 && fmg_js::is_integer(p) && p <= u32::MAX as f64 {
            capital_of.get(&(p as u32)).map(|&i| &state.settlements[i])
        } else {
            None
        }
    };
    let mut out: JsSet<String> = js_set();
    let mut keys: Vec<&String> = borders.iter().collect();
    fmg_js::sort::sort_default_str(&mut keys);
    for key in keys {
        let mut parts = key.split(':').map(fmg_js::num::string_to_number);
        let p = parts.next().unwrap_or(f64::NAN);
        let q = parts.next().unwrap_or(f64::NAN);
        let land = parts.next().unwrap_or(f64::NAN);
        let (Some(a), Some(b)) = (capital(p), capital(q)) else { continue };
        if land_of[a.cell_id as usize] as f64 != land
            || land_of[b.cell_id as usize] as f64 != land
            || !stations.contains(&(a.id as i64))
            || !stations.contains(&(b.id as i64))
        {
            continue;
        }
        if find(&mut parent, a.id as i64) != find(&mut parent, b.id as i64) {
            out.insert(format!("apart:{}~{}", a.id, b.id));
        }
    }
    out
}
