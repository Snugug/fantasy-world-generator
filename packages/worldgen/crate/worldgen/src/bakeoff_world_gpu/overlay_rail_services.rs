//! Lazy on-demand `rail-services` line overlay & shared open-line piece builder matching
//! `packages/tiles/src/world-geojson/step3.ts`.

use super::overlay_rail_colors::{assign_rail_service_colors, service_lane_code, service_route_paths};
use super::world_scene::{ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{finalize_buckets, pack_polyline_uniform};
use crate::bakeoff_tiles::city_rail_services::RailServicePiece;
use crate::bakeoff_tiles::line_extrude::DEFAULT_MAX_MITER;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::rail_stations::RailServiceKind;
use crate::core::{RailService, RailServicePattern, Route, RouteMedium, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::VecDeque;

const BRANCH_LEFT_SLOT_SIGN: i32 = 1;

#[inline]
fn pair_key(a: i32, b: i32) -> (i32, i32) {
    if a < b { (a, b) } else { (b, a) }
}

fn flat_to_pts(coords: &[f32]) -> Vec<[f64; 2]> {
    (0..(coords.len() >> 1)).map(|i| [f64::from(coords[i * 2]), f64::from(coords[i * 2 + 1])]).collect()
}

fn orient_same_way(pts: &[[f64; 2]], along: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let first = along.iter().position(|&p| p == pts[0]);
    let last = along.iter().position(|&p| p == *pts.last().unwrap());
    let mut out = pts.to_vec();
    if let (Some(f), Some(l)) = (first, last) {
        if f > l { out.reverse(); }
    }
    out
}

fn runs_same_way(run: &[[f64; 2]], along: &[[f64; 2]]) -> bool {
    let (a, b, r0) = (along[0], *along.last().unwrap(), run[0]);
    (a[0] - r0[0]).powi(2) + (a[1] - r0[1]).powi(2) <= (b[0] - r0[0]).powi(2) + (b[1] - r0[1]).powi(2)
}

fn compute_stretch_flips(
    services: &[RailService],
    route_by_id: &FxHashMap<u32, &Route>,
    by_route: &FxHashMap<u32, Vec<u32>>,
) -> FxHashMap<u32, bool> {
    let mut links: FxHashMap<u32, Vec<(u32, bool)>> = FxHashMap::default();
    for sv in services {
        for rids in service_route_paths(sv) {
            for w in rids.windows(2) {
                let (Some(&a), Some(&b)) = (route_by_id.get(&w[0]), route_by_id.get(&w[1])) else { continue };
                let shared = [a.from_settlement_id, a.to_settlement_id]
                    .into_iter()
                    .find(|&x| x == b.from_settlement_id || x == b.to_settlement_id);
                let Some(v) = shared else { continue };
                let odd = (a.to_settlement_id == v) != (b.from_settlement_id == v);
                links.entry(a.id).or_default().push((b.id, odd));
                links.entry(b.id).or_default().push((a.id, odd));
            }
        }
    }
    let mut starts: Vec<u32> = by_route.keys().copied().collect();
    starts.sort_unstable();
    let mut flip = FxHashMap::default();
    for start in starts {
        if flip.contains_key(&start) { continue; }
        flip.insert(start, false);
        let mut q = VecDeque::from([start]);
        while let Some(r) = q.pop_front() {
            let f = flip[&r];
            for &(to, odd) in links.get(&r).map(Vec::as_slice).unwrap_or(&[]) {
                if let std::collections::hash_map::Entry::Vacant(e) = flip.entry(to) {
                    e.insert(f != odd);
                    q.push_back(to);
                }
            }
        }
    }
    flip
}

struct BranchSpec {
    trunk: u32,
    side: i32,
    shared: Vec<[f64; 2]>,
}

type ChordRiders = FxHashMap<u32, Vec<(u32, Vec<[f64; 2]>)>>;

fn collect_chord_riders(
    state: &WorldState,
    route_by_id: &FxHashMap<u32, &Route>,
    by_route: &FxHashMap<u32, Vec<u32>>,
) -> (ChordRiders, FxHashMap<u32, Vec<[f64; 2]>>) {
    let mut rail_by_pair: FxHashMap<(i32, i32), u32> = FxHashMap::default();
    for r in state.routes.iter().filter(|r| r.medium == RouteMedium::Rail && r.shared_spans.as_deref().unwrap_or(&[]).is_empty()) {
        rail_by_pair.insert(pair_key(r.from_settlement_id, r.to_settlement_id), r.id);
    }
    let cell_to_st: FxHashMap<u32, i32> = state.settlements.iter().map(|s| (s.cell_id, s.id as i32)).collect();
    let (mut riders, mut own_part) = (FxHashMap::default(), FxHashMap::default());
    for (&id, svs) in by_route {
        let Some(&r) = route_by_id.get(&id) else { continue };
        let spans = r.shared_spans.as_deref().unwrap_or(&[]);
        if spans.len() < 2 { continue; }
        let junc = r.cell_path.iter().skip(1).take(r.cell_path.len().saturating_sub(2))
            .filter_map(|cid| cell_to_st.get(cid).copied())
            .find(|&st| rail_by_pair.contains_key(&pair_key(r.from_settlement_id, st)) && rail_by_pair.contains_key(&pair_key(st, r.to_settlement_id)));
        let Some(junc) = junc else { continue };
        let all = flat_to_pts(&r.coordinates[..]);
        let mut sp = spans.to_vec();
        sp.sort_by_key(|x| x[0]);
        let (s0, s1) = (sp[0], sp[1]);
        let last = all.len().saturating_sub(1);
        for (leg, slice) in [
            (rail_by_pair[&pair_key(r.from_settlement_id, junc)], &all[s0[0] as usize..=(s0[1] as usize).min(last)]),
            (rail_by_pair[&pair_key(junc, r.to_settlement_id)], &all[s1[0] as usize..=(s1[1] as usize).min(last)]),
        ] {
            for &sv in svs { riders.entry(leg).or_insert_with(Vec::new).push((sv, slice.to_vec())); }
        }
        own_part.insert(id, all[s0[1] as usize..=(s1[0] as usize).min(last)].to_vec());
    }
    (riders, own_part)
}

fn collect_branch_specs(
    state: &WorldState,
    route_by_id: &FxHashMap<u32, &Route>,
    by_route: &FxHashMap<u32, Vec<u32>>,
    own_part: &FxHashMap<u32, Vec<[f64; 2]>>,
) -> FxHashMap<u32, BranchSpec> {
    let mut rail_from: FxHashMap<i32, Vec<&Route>> = FxHashMap::default();
    for r in state.routes.iter().filter(|r| r.medium == RouteMedium::Rail && r.shared_spans.as_deref().unwrap_or(&[]).is_empty()) {
        rail_from.entry(r.from_settlement_id).or_default().push(r);
        rail_from.entry(r.to_settlement_id).or_default().push(r);
    }
    let mut branches = FxHashMap::default();
    for &id in by_route.keys() {
        let Some(&r) = route_by_id.get(&id) else { continue };
        let spans = r.shared_spans.as_deref().unwrap_or(&[]);
        if spans.len() != 1 || own_part.contains_key(&id) || r.cell_path.len() < 2 { continue; }
        let all = flat_to_pts(&r.coordinates[..]);
        let last = all.len().saturating_sub(1);
        let (a, b) = (spans[0][0].min(spans[0][1]) as usize, spans[0][0].max(spans[0][1]) as usize);
        let at_start = a == 0;
        if (!at_start && b != last) || b <= a || b > last { continue; }
        let st = if at_start { r.from_settlement_id } else { r.to_settlement_id };
        let second = if at_start { r.cell_path[1] } else { r.cell_path[r.cell_path.len() - 2] };
        let trunk = rail_from.get(&st).and_then(|list| {
            list.iter().find(|t| t.cell_path.len() >= 2 && (if t.from_settlement_id == st { t.cell_path[1] } else { t.cell_path[t.cell_path.len() - 2] }) == second)
        });
        let Some(tr) = trunk else { continue };
        let mut shared = all[a..=b].to_vec();
        let j = if at_start { b } else { a };
        let before = all[if at_start { j.saturating_sub(1) } else { (j + 1).min(last) }];
        let after = all[if at_start { (j + 3).min(last) } else { j.saturating_sub(3) }];
        let here = all[j];
        let cross = (here[0] - before[0]) * (after[1] - here[1]) - (here[1] - before[1]) * (after[0] - here[0]);
        if !at_start { shared.reverse(); }
        branches.insert(id, BranchSpec { trunk: tr.id, side: if cross >= 0.0 { 1 } else { -1 }, shared });
    }
    branches
}

struct PieceCollector<'a> {
    colour: &'a FxHashMap<u32, u32>,
    goods: &'a FxHashSet<u32>,
    express: &'a FxHashSet<u32>,
    pieces: Vec<RailServicePiece>,
}

impl PieceCollector<'_> {
    fn push(&mut self, sv: u32, route_id: u32, slot: f64, pts: &[[f64; 2]], lanes: usize, band: usize) {
        if pts.len() < 2 { return; }
        let (mut nx, mut ny) = (Vec::with_capacity(pts.len()), Vec::with_capacity(pts.len()));
        let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[lon, lat] in pts {
            let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
            nx.push(mx); ny.push(my);
            min_nx = min_nx.min(mx); min_ny = min_ny.min(my);
            max_nx = max_nx.max(mx); max_ny = max_ny.max(my);
        }
        let cat = if self.goods.contains(&sv) { 9.0 } else if self.express.contains(&sv) { 10.0 } else { 8.0 };
        let colour = self.colour.get(&sv).copied().unwrap_or(sv);
        self.pieces.push(RailServicePiece {
            service_id: sv, route_id, cat, colour, slot, lanes, band,
            pts_lon_lat: pts.to_vec(), min_nx, min_ny, max_nx, max_ny, nx, ny,
        });
    }
}

fn collect_trunks_and_branches(
    col: &mut PieceCollector<'_>,
    route_by_id: &FxHashMap<u32, &Route>,
    by_route: &FxHashMap<u32, Vec<u32>>,
    riders: &ChordRiders,
    own_part: &FxHashMap<u32, Vec<[f64; 2]>>,
    branches: &FxHashMap<u32, BranchSpec>,
    drawn_pts: &FxHashMap<u32, Vec<[f64; 2]>>,
) {
    let mut b_riders: FxHashMap<u32, Vec<(u32, i32, u32)>> = FxHashMap::default();
    let mut b_way: FxHashMap<u32, bool> = FxHashMap::default();
    for (&id, b) in branches {
        let Some(along) = drawn_pts.get(&b.trunk) else { continue };
        let same = runs_same_way(&b.shared, along);
        b_way.insert(id, same);
        for &sv in by_route.get(&id).map(Vec::as_slice).unwrap_or(&[]) {
            b_riders.entry(b.trunk).or_default().push((sv, if same { b.side } else { -b.side }, id));
        }
    }
    let mut on_trunk: FxHashMap<(u32, u32), (f64, usize, usize)> = FxHashMap::default();
    let mut line_ids: Vec<u32> = by_route.keys().chain(riders.keys()).chain(b_riders.keys()).copied().collect();
    line_ids.sort_unstable(); line_ids.dedup();
    for id in line_ids {
        if branches.contains_key(&id) || !route_by_id.contains_key(&id) { continue; }
        let pts = &drawn_pts[&id];
        if pts.len() < 2 { continue; }
        let mut own = by_route.get(&id).cloned().unwrap_or_default();
        let ride = riders.get(&id).map(Vec::as_slice).unwrap_or(&[]);
        let br = b_riders.get(&id).map(Vec::as_slice).unwrap_or(&[]);
        let mut left: Vec<u32> = br.iter().filter(|x| x.1 > 0).map(|x| x.0).collect();
        left.sort_unstable(); left.dedup();
        let mut right: Vec<u32> = br.iter().filter(|x| x.1 <= 0).map(|x| x.0).collect();
        right.sort_unstable(); right.dedup();
        let mut middle: Vec<u32> = own.iter().copied().chain(ride.iter().map(|x| x.0)).filter(|sv| !left.contains(sv) && !right.contains(sv)).collect();
        middle.sort_unstable(); middle.dedup();
        let lanes: Vec<u32> = if BRANCH_LEFT_SLOT_SIGN > 0 { [right, middle, left].concat() } else { [left, middle, right].concat() };
        let mut by_id = lanes.clone(); by_id.sort_unstable();
        let slot_of = |sv: u32| lanes.iter().position(|&x| x == sv).unwrap_or(0) as f64 - (lanes.len() as f64 - 1.0) * 0.5;
        let band_of = |sv: u32| by_id.iter().position(|&x| x == sv).unwrap_or(0);
        for &(sv, _, rid) in br { on_trunk.insert((rid, sv), (slot_of(sv), lanes.len(), band_of(sv))); }
        if own_part.contains_key(&id) {
            own.sort_unstable();
            for (k, &sv) in own.iter().enumerate() { col.push(sv, id, k as f64 - (own.len() as f64 - 1.0) * 0.5, pts, own.len(), k); }
        } else {
            for &sv in &own { col.push(sv, id, slot_of(sv), pts, lanes.len(), band_of(sv)); }
            for (sv, rpts) in ride { col.push(*sv, id, slot_of(*sv), &orient_same_way(rpts, pts), lanes.len(), band_of(*sv)); }
        }
    }
    for &id in branches.keys() {
        let r = route_by_id[&id];
        let mut all = flat_to_pts(&r.coordinates[..]);
        let sp = r.shared_spans.as_deref().unwrap()[0];
        if sp[0].min(sp[1]) != 0 { all.reverse(); }
        let same = b_way.get(&id).copied().unwrap_or(true);
        for &sv in by_route.get(&id).map(Vec::as_slice).unwrap_or(&[]) {
            if let Some(&(slot, lanes, band)) = on_trunk.get(&(id, sv)) {
                col.push(sv, id, if same { slot } else { -slot }, &all, lanes, band);
            }
        }
    }
}

/// Computes all world-level open-line `RailServicePiece`s (reused by both world overlay and city overrides).
pub(super) fn build_rail_service_pieces(state: &WorldState) -> Vec<RailServicePiece> {
    let services = state.rail_services.as_deref().unwrap_or(&[]);
    if services.is_empty() { return Vec::new(); }
    let mut by_route: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    for sv in services {
        let mut rids = FxHashSet::default();
        for p in service_route_paths(sv) { rids.extend(p.iter().copied()); }
        for rid in rids { by_route.entry(rid).or_default().push(sv.id); }
    }
    let route_by_id: FxHashMap<u32, &Route> = state.routes.iter().map(|r| (r.id, r)).collect();
    let colour = assign_rail_service_colors(services, &state.routes);
    let goods: FxHashSet<u32> = services.iter().filter(|s| s.kind == RailServiceKind::Goods).map(|s| s.id).collect();
    let express: FxHashSet<u32> = services.iter().filter(|s| s.pattern == Some(RailServicePattern::Express)).map(|s| s.id).collect();
    let flip = compute_stretch_flips(services, &route_by_id, &by_route);
    let (riders, own_part) = collect_chord_riders(state, &route_by_id, &by_route);
    let branches = collect_branch_specs(state, &route_by_id, &by_route, &own_part);

    let mut drawn_pts: FxHashMap<u32, Vec<[f64; 2]>> = FxHashMap::default();
    let mut ids: FxHashSet<u32> = by_route.keys().chain(riders.keys()).copied().collect();
    ids.extend(branches.values().map(|b| b.trunk));
    for id in ids {
        let Some(&r) = route_by_id.get(&id) else { continue };
        let mut pts = own_part.get(&id).cloned().unwrap_or_else(|| flat_to_pts(&r.coordinates[..]));
        if flip.get(&id).copied().unwrap_or(false) { pts.reverse(); }
        drawn_pts.insert(id, pts);
    }

    let mut col = PieceCollector { colour: &colour, goods: &goods, express: &express, pieces: Vec::new() };
    collect_trunks_and_branches(&mut col, &route_by_id, &by_route, &riders, &own_part, &branches, &drawn_pts);
    col.pieces
}

pub(super) fn build_rail_services_overlay(state: &WorldState, world_bounds: [f64; 4]) -> ChunkedLineLayer {
    let pieces = build_rail_service_pieces(state);
    if pieces.is_empty() { return ChunkedLineLayer::default(); }
    let mut grid = WorldChunkGrid::new(world_bounds);
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let miter = DEFAULT_MAX_MITER as f32;
    for p in &pieces {
        for copy in [1u32, 2u32] {
            let sb = service_lane_code(copy, p.slot, p.lanes, p.band, false);
            pack_polyline_uniform(&mut grid, &mut buckets, &p.nx, &p.ny, [p.service_id as f32, p.cat, p.colour as f32, sb], miter);
        }
    }
    finalize_buckets(buckets)
}
