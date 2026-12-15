//! Port of packages/generator/src/rail/drawn-steps.ts.
//!
//! Steps of a plan that, as drawn, run too long underground or too steep in the open air.

use super::dry_land::is_dry_land_cell;
use super::plan_memo::{PairProfiles, EARTHWORKS_METERS};
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::ground_profile_of_cell_pair;
use crate::core::{CultureStatus, Route, TransportTechParams, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::rail_economics::{tunnel_cap_meters, RAIL_ECONOMICS};
use crate::gen::terrain_ground::{ground_elevation_at, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell;
#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashSet;

/// `twinHalfEdge(state, he)`: the half-edge the other way over the same edge, or -1.
pub fn twin_half_edge(state: &WorldState, he: u32) -> i32 {
    let mesh = &state.mesh;
    let mut u: i64 = -1;
    // The half-edge's origin: the cell whose neighbour range holds it.
    let mut lo: i64 = 0;
    let mut hi: i64 = mesh.cell_count as i64 - 1;
    while lo <= hi {
        let mid = (lo + hi) >> 1;
        if mesh.cell_neighbor_offsets[mid as usize] <= he {
            u = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    let v = mesh.cell_neighbor_ids[he as usize] as usize;
    for k in mesh.cell_neighbor_offsets[v]..mesh.cell_neighbor_offsets[v + 1] {
        if mesh.cell_neighbor_ids[k as usize] as i64 == u {
            return k as i32;
        }
    }
    -1
}

struct Crossing {
    from: f64,
    to: f64,
    cap: f64,
    cells: [u32; 2],
}

/// For each drawn tunnel longer than the cap of the tunnels where it lies (the cap the planner holds a
/// step to, with its tolerance), the planned step with the greatest fall beside where the drawn line
/// crosses, under that tunnel, a step too steep to climb in the open. Barring it moves the line.
/// A crossing's tunnel is placed as `withTunnelSpans` places it.
///
/// `barred(he)`: whether half-edge `he` is in the TS `barred` set.
pub fn steps_tunnelled_over_cap(
    tg: &TerrainGround,
    state: &WorldState,
    routes: &[&Route],
    tech: &TransportTechParams,
    barred: impl Fn(u32) -> bool,
    pair_profiles: &mut PairProfiles,
) -> Vec<u32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let r_m = state.meta.planet_radius_meters;
    let tunneller_cultures: FxHashSet<u32> = state
        .cultures
        .iter()
        .filter(|c| {
            c.status.unwrap_or(CultureStatus::Living) == CultureStatus::Living
                && RAIL_ECONOMICS.tunneller_styles.contains(&c.architectural_style.as_str())
        })
        .map(|c| c.id)
        .collect();
    let tunneller_polities: FxHashSet<u32> =
        state.polities.iter().filter(|p| tunneller_cultures.contains(&p.dominant_culture_id)).map(|p| p.id).collect();
    let mut out: Vec<u32> = Vec::new();
    for r in routes {
        let Some(spans) = r.tunnel_spans.as_ref() else { continue };
        let path: &[u32] = &r.cell_path;
        if spans.is_empty() || path.len() < 2 {
            continue;
        }
        let c: &[f32] = &r.coordinates;
        let n = c.len() / 2;
        let mut along = vec![0.0f64; n];
        for k in 1..n {
            along[k] = along[k - 1]
                + haversine_meters(c[2 * k - 2] as f64, c[2 * k - 1] as f64, c[2 * k] as f64, c[2 * k + 1] as f64, r_m);
        }
        // Every crossing of the drawn line from one cell to the next over ground too steep to climb in the open.
        let mut crossings: Vec<Crossing> = Vec::new();
        let mut prev = find_nearest_cell(mesh, c[0] as f64, c[1] as f64, path[0] as f64);
        for k in 1..n {
            let next = find_nearest_cell(mesh, c[2 * k] as f64, c[2 * k + 1] as f64, prev as f64);
            if next == prev {
                continue;
            }
            let u = prev;
            prev = next;
            if !is_dry_land_cell(state, u as u32) || !is_dry_land_cell(state, next as u32) {
                continue;
            }
            let (sustained_grade, tunnel_meters, length_meters) = {
                let piece = ground_profile_of_cell_pair(tg, state, pair_profiles, u as u32, next as u32);
                (piece.sustained_grade, piece.tunnel_meters, piece.length_meters)
            };
            if !(sustained_grade > RAILWAY_ENGINEERING_RULES.ruling_gradient) || !(tunnel_meters > 0.0) {
                continue;
            }
            let at = (along[k - 1] + along[k]) / 2.0;
            let upward = cells.elevation_meters[next] >= cells.elevation_meters[u];
            let half = length_meters / 2.0;
            let tunneller = tunneller_polities.contains(&(cells.polity_id[u] as u32))
                || tunneller_polities.contains(&(cells.polity_id[next] as u32));
            crossings.push(Crossing {
                from: if upward { at + half - tunnel_meters } else { at - half },
                to: if upward { at + half } else { at - half + tunnel_meters },
                cap: tunnel_cap_meters(tech.rail_maturity, tunneller) * (1.0 + RAIL_ECONOMICS.tunnel_cap_tolerance),
                cells: [u as u32, next as u32],
            });
        }
        for &[a, b] in spans {
            let lo = along[a.min(b) as usize];
            let hi = along[a.max(b) as usize];
            let under: Vec<&Crossing> = crossings.iter().filter(|x| x.from <= hi + 1.0 && x.to >= lo - 1.0).collect();
            if under.is_empty() {
                continue;
            }
            let caps: Vec<f64> = under.iter().map(|x| x.cap).collect();
            if hi - lo <= fmg_js::max_n(&caps) {
                continue;
            }
            // The planned steps beside the crossing; where none can be barred (over water, or already barred), those a ring further out.
            let mut near: FxHashSet<u32> = under.iter().flat_map(|x| x.cells).collect();
            let mut best: i64 = -1;
            let mut ring = 0;
            while ring < 3 && best < 0 {
                let mut best_fall = -1.0;
                for i in 0..path.len() - 1 {
                    let u = path[i];
                    let v = path[i + 1];
                    if !near.contains(&u) && !near.contains(&v) {
                        continue;
                    }
                    // A step over water is a bridge; the planner prices only dry steps, so only those can be barred.
                    if !is_dry_land_cell(state, u) || !is_dry_land_cell(state, v) {
                        continue;
                    }
                    let fall = (cells.elevation_meters[v as usize] as f64 - cells.elevation_meters[u as usize] as f64).abs();
                    if fall <= best_fall {
                        continue;
                    }
                    for h in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
                        if mesh.cell_neighbor_ids[h as usize] == v && !barred(h) {
                            best = h as i64;
                            best_fall = fall;
                        }
                    }
                }
                let mut wider: FxHashSet<u32> = near.clone();
                for &u in &near {
                    for h in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
                        wider.insert(mesh.cell_neighbor_ids[h as usize]);
                    }
                }
                near = wider;
                ring += 1;
            }
            if best >= 0 {
                out.push(best as u32);
            }
        }
    }
    out
}

/// For each drawn line that climbs faster than the ruling gradient on the ground the map shows
/// (earthworks allowed, over 2–30 km, outside its tunnels; the measure the drawing is held to), the
/// half-edge of its planned step with the greatest fall where it does so.
pub fn steps_too_steep_as_drawn(tg: &TerrainGround, state: &WorldState, routes: &[&Route]) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    for r in routes {
        if let Some(he) = steep_step_of(tg, state, r) {
            out.push(he);
        }
    }
    out
}

/// What one route reads as in [`steps_too_steep_as_drawn`], by what it reads: the ground's shared
/// nearest-cell hint as the route is begun (the walk to each sample's cell starts from it), the
/// route's cells, its drawn coordinates and its tunnels. The reading is a function of these and the
/// world alone; with it is kept the hint the route leaves behind, which a reading kept is given back,
/// so the queries after it start where they would have.
#[derive(Default)]
pub struct SteepKept {
    kept: rustc_hash::FxHashMap<SteepKey, (Option<u32>, usize)>,
}

#[derive(PartialEq, Eq, Hash)]
struct SteepKey {
    path: Vec<u32>,
    coords: Vec<u32>,
    tunnels: Option<Vec<[u32; 2]>>,
}

/// [`steps_too_steep_as_drawn`], each route's reading kept in `kept` for the world's later rounds.
pub fn steps_too_steep_as_drawn_kept(tg: &TerrainGround, state: &WorldState, routes: &[&Route], kept: &mut SteepKept) -> Vec<u32> {
    let keys: Vec<SteepKey> = routes
        .iter()
        .map(|r| SteepKey {
            path: r.cell_path.to_vec(),
            coords: r.coordinates.iter().map(|x| x.to_bits()).collect(),
            tunnels: r.tunnel_spans.clone(),
        })
        .collect();
    #[cfg(feature = "parallel")]
    {
        let missing: Vec<usize> = (0..routes.len()).filter(|&i| !kept.kept.contains_key(&keys[i])).collect();
        if missing.len() >= 4 {
            let _ = tg.get(state);
            let computed: Vec<(usize, Option<u32>)> = missing.par_iter().map(|&i| (i, steep_step_of(tg, state, routes[i]))).collect();
            let mut res: Vec<Option<u32>> = vec![None; routes.len()];
            for (i, found) in computed {
                res[i] = found;
            }
            let mut out = Vec::new();
            for (i, key) in keys.into_iter().enumerate() {
                let found = match kept.kept.get(&key) {
                    Some(&(f, _)) => f,
                    None => {
                        let f = res[i];
                        kept.kept.insert(key, (f, 0));
                        f
                    }
                };
                if let Some(he) = found {
                    out.push(he);
                }
            }
            return out;
        }
    }
    let mut out = Vec::new();
    for (r, key) in routes.iter().zip(keys.into_iter()) {
        if let Some(he) = kept.kept.entry(key).or_insert_with(|| (steep_step_of(tg, state, r), 0)).0 {
            out.push(he);
        }
    }
    out
}

/// One route of [`steps_too_steep_as_drawn`]: the half-edge it gives, if any.
fn steep_step_of(tg: &TerrainGround, state: &WorldState, r: &Route) -> Option<u32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let r_m = state.meta.planet_radius_meters;
    let path: &[u32] = &r.cell_path;
    if path.len() < 2 {
        return None;
    }
    let c: &[f32] = &r.coordinates;
    let n = c.len() / 2;
    let tunnels: &[[u32; 2]] = r.tunnel_spans.as_deref().unwrap_or(&[]);
    let in_tunnel = |k: usize| -> bool { tunnels.iter().any(|&[a, b]| k >= a.min(b) as usize && k <= a.max(b) as usize) };
    let mut h: Vec<f64> = Vec::new();
    let mut at: Vec<f64> = Vec::new();
    let mut ok: Vec<bool> = Vec::new();
    let mut cell_at: Vec<u32> = Vec::new();
    let mut hint = path[0] as usize;
    for k in 0..n {
        let seg = if k == 0 {
            0.0
        } else {
            haversine_meters(c[2 * k - 2] as f64, c[2 * k - 1] as f64, c[2 * k] as f64, c[2 * k + 1] as f64, r_m)
        };
        let steps = if k == 0 { 1.0 } else { fmg_js::max(1.0, (seg / 1000.0).ceil()) };
        let mut s = 1.0;
        while s <= steps {
            let t = s / steps;
            let lon = if k == 0 { c[0] as f64 } else { c[2 * k - 2] as f64 + (c[2 * k] as f64 - c[2 * k - 2] as f64) * t };
            let lat = if k == 0 { c[1] as f64 } else { c[2 * k - 1] as f64 + (c[2 * k + 1] as f64 - c[2 * k - 1] as f64) * t };
            at.push(if k == 0 { 0.0 } else { at[at.len() - 1] + seg / steps });
            h.push(fmg_js::max(0.0, ground_elevation_at(tg, state, lon, lat)));
            ok.push(if k == 0 { !in_tunnel(0) } else { !in_tunnel(k - 1) && !in_tunnel(k) });
            hint = find_nearest_cell(mesh, fmg_js::fround(lon), fmg_js::fround(lat), hint as f64);
            cell_at.push(hint as u32);
            s += 1.0;
        }
    }
    let mut worst = 0.0;
    let mut wi: i64 = -1;
    let mut wj: i64 = -1;
    for i in 0..h.len() {
        if !ok[i] {
            continue;
        }
        let mut j = i + 1;
        while j < h.len() && ok[j] {
            let run = at[j] - at[i];
            if run > 30_000.0 {
                break;
            }
            if run >= 2000.0 {
                let g = fmg_js::max(0.0, (h[j] - h[i]).abs() - 2.0 * EARTHWORKS_METERS) / run;
                if g > worst {
                    worst = g;
                    wi = i as i64;
                    wj = j as i64;
                }
            }
            j += 1;
        }
    }
    if worst <= RAILWAY_ENGINEERING_RULES.ruling_gradient {
        return None;
    }
    let near: FxHashSet<u32> = cell_at[wi as usize..(wj + 1) as usize].iter().copied().collect();
    let mut best: i64 = -1;
    let mut best_fall = -1.0;
    for i in 0..path.len() - 1 {
        let u = path[i];
        let v = path[i + 1];
        if !near.contains(&u) && !near.contains(&v) {
            continue;
        }
        let fall = (cells.elevation_meters[v as usize] as f64 - cells.elevation_meters[u as usize] as f64).abs();
        if fall <= best_fall {
            continue;
        }
        for k in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
            if mesh.cell_neighbor_ids[k as usize] == v {
                best = k as i64;
                best_fall = fall;
            }
        }
    }
    (best >= 0).then_some(best as u32)
}
