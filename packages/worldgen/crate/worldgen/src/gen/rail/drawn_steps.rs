//! Steps of a plan that, as drawn, run too long underground or too steep in the open air.

use std::cmp::Ordering;
use super::dry_land::is_dry_land_cell;
use super::plan_memo::{PairProfiles, EARTHWORKS_METERS};
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::ground_profile_of_cell_pair;
use crate::core::geo::haversine_meters;
use crate::core::{CultureStatus, Route, TransportTechParams, WorldState};
use crate::gen::rail_economics::{tunnel_cap_meters, RAIL_ECONOMICS};
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell;
use rayon::prelude::*;
use rustc_hash::{FxHashMap, FxHashSet};

/// The half-edge the other way over the same edge as half-edge `he`, or -1.
pub fn twin_half_edge(state: &WorldState, he: u32) -> i32 {
    let mesh = &state.mesh;
    // The half-edge's origin: the cell whose neighbour range holds it.
    let u = mesh.cell_neighbor_offsets[..mesh.cell_count as usize].partition_point(|&o| o <= he) as i64 - 1;
    let v = mesh.cell_neighbor_ids[he as usize] as usize;
    (mesh.cell_neighbor_offsets[v]..mesh.cell_neighbor_offsets[v + 1])
        .find(|&k| mesh.cell_neighbor_ids[k as usize] as i64 == u)
        .map_or(-1, |k| k as i32)
}

/// Where the drawn line crosses from one cell to the next over ground too steep to climb in the
/// open: the stretch (metres along the line) its tunnel takes, the tunnel cap there, and the cells.
struct Crossing {
    from: f64,
    to: f64,
    cap: f64,
    cells: [u32; 2],
}

/// Metres along polyline `c` at each of its points.
fn metres_along(c: &[f32], r_m: f64) -> Vec<f64> {
    let n = c.len() / 2;
    let mut along = vec![0.0f64; n];
    for k in 1..n {
        along[k] = along[k - 1] + haversine_meters(c[2 * k - 2] as f64, c[2 * k - 1] as f64, c[2 * k] as f64, c[2 * k + 1] as f64, r_m);
    }
    along
}

/// The step of `path` with the greatest fall that has a cell in `near` (only dry steps with
/// `dry_only`), as the half-edge `barred` does not bar.
fn steepest_step(state: &WorldState, path: &[u32], near: &FxHashSet<u32>, dry_only: bool, barred: impl Fn(u32) -> bool) -> Option<u32> {
    let (mesh, elevation) = (&state.mesh, &state.cells.elevation_meters);
    let mut best = None;
    let mut best_fall = -1.0;
    for w in path.windows(2) {
        let (u, v) = (w[0], w[1]);
        if (!near.contains(&u) && !near.contains(&v)) || (dry_only && (!is_dry_land_cell(state, u) || !is_dry_land_cell(state, v))) {
            continue;
        }
        let fall = (elevation[v as usize] as f64 - elevation[u as usize] as f64).abs();
        if fall <= best_fall {
            continue;
        }
        for h in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
            if mesh.cell_neighbor_ids[h as usize] == v && !barred(h) {
                best = Some(h);
                best_fall = fall;
            }
        }
    }
    best
}

/// The polities whose cultures dig tunnels.
fn tunneller_polities(state: &WorldState) -> FxHashSet<u32> {
    let cultures: FxHashSet<u32> = state
        .cultures
        .iter()
        .filter(|c| {
            c.status.unwrap_or(CultureStatus::Living) == CultureStatus::Living
                && RAIL_ECONOMICS.tunneller_styles.contains(&c.architectural_style.as_str())
        })
        .map(|c| c.id)
        .collect();
    state.polities.iter().filter(|p| cultures.contains(&p.dominant_culture_id)).map(|p| p.id).collect()
}

/// What [`steps_tunnelled_over_cap`] reads of the world.
struct TunnelCheck<'w> {
    tg: &'w TerrainGround,
    state: &'w WorldState,
    tech: &'w TransportTechParams,
    tunnellers: FxHashSet<u32>,
}

impl TunnelCheck<'_> {
    /// Every crossing of drawn line `c` (`along` it, starting in cell `first`) from one dry cell to
    /// the next over ground too steep to climb in the open, its tunnel placed as tunnel spans are.
    fn steep_crossings(&self, c: &[f32], along: &[f64], first: u32, pair_profiles: &mut PairProfiles) -> Vec<Crossing> {
        let (mesh, cells) = (&self.state.mesh, &self.state.cells);
        let mut crossings: Vec<Crossing> = Vec::new();
        let mut prev = find_nearest_cell(mesh, c[0] as f64, c[1] as f64, first as f64);
        for k in 1..c.len() / 2 {
            let next = find_nearest_cell(mesh, c[2 * k] as f64, c[2 * k + 1] as f64, prev as f64);
            if next == prev {
                continue;
            }
            let u = std::mem::replace(&mut prev, next);
            if !is_dry_land_cell(self.state, u as u32) || !is_dry_land_cell(self.state, next as u32) {
                continue;
            }
            let piece = ground_profile_of_cell_pair(self.tg, self.state, pair_profiles, u as u32, next as u32);
            if piece.sustained_grade.partial_cmp(&RAILWAY_ENGINEERING_RULES.ruling_gradient) != Some(Ordering::Greater) || piece.tunnel_meters <= 0.0 || piece.tunnel_meters.is_nan() {
                continue;
            }
            let at = (along[k - 1] + along[k]) / 2.0;
            let upward = cells.elevation_meters[next] >= cells.elevation_meters[u];
            let half = piece.length_meters / 2.0;
            let tunneller = self.tunnellers.contains(&(cells.polity_id[u] as u32)) || self.tunnellers.contains(&(cells.polity_id[next] as u32));
            crossings.push(Crossing {
                from: if upward { at + half - piece.tunnel_meters } else { at - half },
                to: if upward { at + half } else { at - half + piece.tunnel_meters },
                cap: tunnel_cap_meters(self.tech.rail_maturity, tunneller) * (1.0 + RAIL_ECONOMICS.tunnel_cap_tolerance),
                cells: [u as u32, next as u32],
            });
        }
        crossings
    }

    /// The step to bar for a tunnel from `lo` to `hi` metres along: none where the tunnel is within
    /// the caps of the crossings under it; else the steepest step beside them, a ring further out
    /// where none can be barred (over water, or already barred).
    fn step_to_bar(&self, path: &[u32], crossings: &[Crossing], lo: f64, hi: f64, barred: &impl Fn(u32) -> bool) -> Option<u32> {
        let under: Vec<&Crossing> = crossings.iter().filter(|x| x.from <= hi + 1.0 && x.to >= lo - 1.0).collect();
        if under.is_empty() || hi - lo <= under.iter().map(|x| x.cap).fold(f64::NEG_INFINITY, f64::max) {
            return None;
        }
        let mesh = &self.state.mesh;
        let mut near: FxHashSet<u32> = under.iter().flat_map(|x| x.cells).collect();
        for _ in 0..3 {
            if let Some(h) = steepest_step(self.state, path, &near, true, barred) {
                return Some(h);
            }
            let ring: Vec<u32> = near
                .iter()
                .flat_map(|&u| mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1])
                .map(|h| mesh.cell_neighbor_ids[h as usize])
                .collect();
            near.extend(ring);
        }
        None
    }
}

/// For each drawn tunnel longer than the cap of the tunnels where it lies (the cap the planner holds a
/// step to, with its tolerance), the planned step with the greatest fall beside where the drawn line
/// crosses, under that tunnel, a step too steep to climb in the open. Barring it moves the line.
/// `barred(he)`: whether half-edge `he` is barred already.
pub fn steps_tunnelled_over_cap(
    tg: &TerrainGround,
    state: &WorldState,
    routes: &[&Route],
    tech: &TransportTechParams,
    barred: impl Fn(u32) -> bool,
    pair_profiles: &mut PairProfiles,
) -> Vec<u32> {
    let check = TunnelCheck { tg, state, tech, tunnellers: tunneller_polities(state) };
    let mut out: Vec<u32> = Vec::new();
    for r in routes {
        let Some(spans) = r.tunnel_spans.as_ref() else { continue };
        let path: &[u32] = &r.cell_path;
        if spans.is_empty() || path.len() < 2 {
            continue;
        }
        let along = metres_along(&r.coordinates, state.meta.planet_radius_meters);
        let crossings = check.steep_crossings(&r.coordinates, &along, path[0], pair_profiles);
        for &[a, b] in spans {
            let (lo, hi) = (along[a.min(b) as usize], along[a.max(b) as usize]);
            out.extend(check.step_to_bar(path, &crossings, lo, hi, &barred));
        }
    }
    out
}

/// A route's reading is a function of its cells, drawn coordinates and tunnels (and the world).
#[derive(Default)]
pub struct SteepKept {
    kept: FxHashMap<SteepKey, Option<u32>>,
}

#[derive(PartialEq, Eq, Hash)]
struct SteepKey {
    path: Vec<u32>,
    coords: Vec<u32>,
    tunnels: Option<Vec<[u32; 2]>>,
}

/// For each route, the step to bar where its drawn line climbs too steeply in the open, each
/// route's reading kept in `kept` for the world's later rounds.
pub fn steps_too_steep_as_drawn_kept(tg: &TerrainGround, state: &WorldState, routes: &[&Route], kept: &mut SteepKept) -> Vec<u32> {
    let keys: Vec<SteepKey> = routes
        .iter()
        .map(|r| SteepKey { path: r.cell_path.to_vec(), coords: r.coordinates.iter().map(|x| x.to_bits()).collect(), tunnels: r.tunnel_spans.clone() })
        .collect();
    let mut fresh: Vec<Option<Option<u32>>> = vec![None; routes.len()];
    let missing: Vec<usize> = (0..routes.len()).filter(|&i| !kept.kept.contains_key(&keys[i])).collect();
    if missing.len() >= 4 {
        let _ = tg.get(state);
        for (i, found) in missing.par_iter().map(|&i| (i, steep_step_of(tg, state, routes[i]))).collect::<Vec<_>>() {
            fresh[i] = Some(found);
        }
    }
    let mut out = Vec::new();
    for ((r, key), fresh) in routes.iter().zip(keys).zip(fresh) {
        out.extend(*kept.kept.entry(key).or_insert_with(|| fresh.unwrap_or_else(|| steep_step_of(tg, state, r))));
    }
    out
}

/// The drawn line sampled about every km: the ground under each sample, metres along, whether it is
/// in the open (not in a tunnel) and its cell.
struct Samples {
    h: Vec<f64>,
    at: Vec<f64>,
    open: Vec<bool>,
    cell: Vec<u32>,
}

fn drawn_samples(tg: &TerrainGround, state: &WorldState, r: &Route) -> Samples {
    let c: &[f32] = &r.coordinates;
    let tunnels: &[[u32; 2]] = r.tunnel_spans.as_deref().unwrap_or(&[]);
    let in_tunnel = |k: usize| tunnels.iter().any(|&[a, b]| k >= a.min(b) as usize && k <= a.max(b) as usize);
    let mut sm = Samples { h: Vec::new(), at: Vec::new(), open: Vec::new(), cell: Vec::new() };
    let mut hint = r.cell_path[0] as usize;
    let mut sampler = ground_sampler(tg, state);
    let mut add = |sm: &mut Samples, lon: f64, lat: f64, at: f64, open: bool| {
        sm.at.push(at);
        sm.h.push(f64::max(0.0, sampler.sample(lon, lat)));
        sm.open.push(open);
        hint = find_nearest_cell(&state.mesh, lon as f32 as f64, lat as f32 as f64, hint as f64);
        sm.cell.push(hint as u32);
    };
    add(&mut sm, c[0] as f64, c[1] as f64, 0.0, !in_tunnel(0));
    for k in 1..c.len() / 2 {
        let (x0, y0, x1, y1) = (c[2 * k - 2] as f64, c[2 * k - 1] as f64, c[2 * k] as f64, c[2 * k + 1] as f64);
        let seg = haversine_meters(x0, y0, x1, y1, state.meta.planet_radius_meters);
        let steps = f64::max(1.0, (seg / 1000.0).ceil());
        let mut s = 1.0;
        while s <= steps {
            let t = s / steps;
            let at = sm.at[sm.at.len() - 1] + seg / steps;
            add(&mut sm, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, at, !in_tunnel(k - 1) && !in_tunnel(k));
            s += 1.0;
        }
    }
    sm
}

/// The open run of 2 to 30 km with the steepest grade beyond the earthworks, as sample indexes.
fn steepest_open_run(sm: &Samples) -> Option<(usize, usize)> {
    let mut worst = 0.0;
    let mut run_at = None;
    for i in (0..sm.h.len()).filter(|&i| sm.open[i]) {
        for j in (i + 1..sm.h.len()).take_while(|&j| sm.open[j] && (sm.at[j] - sm.at[i]).partial_cmp(&30_000.0) != Some(Ordering::Greater)) {
            let run = sm.at[j] - sm.at[i];
            if run >= 2000.0 {
                let g = f64::max(0.0, (sm.h[j] - sm.h[i]).abs() - 2.0 * EARTHWORKS_METERS) / run;
                if g > worst {
                    worst = g;
                    run_at = Some((i, j));
                }
            }
        }
    }
    run_at.filter(|_| worst > RAILWAY_ENGINEERING_RULES.ruling_gradient)
}

/// One route of [`steps_too_steep_as_drawn_kept`]: the half-edge it gives, if any.
fn steep_step_of(tg: &TerrainGround, state: &WorldState, r: &Route) -> Option<u32> {
    if r.cell_path.len() < 2 || r.coordinates.len() < 2 {
        return None;
    }
    let sm = drawn_samples(tg, state, r);
    let (wi, wj) = steepest_open_run(&sm)?;
    let near: FxHashSet<u32> = sm.cell[wi..=wj].iter().copied().collect();
    steepest_step(state, &r.cell_path, &near, false, |_| false)
}
