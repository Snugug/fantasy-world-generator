//! Inter-continental and cross-sea maritime trade corridor generation.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::{find_sea_path, shortest_land_network_distance, OceanCellOverrides, SeaEnds};
use crate::core::geo::haversine_meters;
use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldMeta, WorldState};
use std::collections::{BTreeMap, BTreeSet};

fn tier_weight(s: &Settlement) -> f64 {
    match s.administrative_tier {
        AdministrativeTier::Capital => 4.0,
        AdministrativeTier::Provincial => 3.0,
        AdministrativeTier::Municipal => 2.0,
        _ => 1.0,
    }
}

struct LandmassPorts<'s> {
    ports: Vec<&'s Settlement>,
}

struct PairCand<'s> {
    a: &'s Settlement,
    b: &'s Settlement,
    dist: f64,
    score: f64,
}

/// Labels every land cell with the id of its connected landmass (-1 for water).
fn label_land_components(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut cell_land_comp = vec![-1i32; n];
    let mut next_land_comp = 0;
    let is_land = |c: usize| state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1;
    let mut lq: Vec<usize> = Vec::new();
    for c in 0..n {
        if cell_land_comp[c] != -1 || !is_land(c) {
            continue;
        }
        let cid = next_land_comp;
        next_land_comp += 1;
        cell_land_comp[c] = cid;
        lq.clear();
        lq.push(c);
        let mut qi = 0;
        while qi < lq.len() {
            let u = lq[qi];
            qi += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                if cell_land_comp[nb] == -1 && is_land(nb) {
                    cell_land_comp[nb] = cid;
                    lq.push(nb);
                }
            }
        }
    }
    cell_land_comp
}

/// The map width (km, at least 800) and how much it boosts the number of sea crossings.
fn map_scale_and_boost(meta: &WorldMeta) -> (f64, f64) {
    let map_scale_km = f64::max(800.0, {
        let w = meta.params.map_width_km.unwrap_or(f64::NAN);
        if w != 0.0 && !w.is_nan() {
            w
        } else {
            3200.0
        }
    });
    let scale_boost = if map_scale_km >= 8000.0 {
        1.65
    } else if map_scale_km >= 5000.0 {
        1.3
    } else {
        1.0
    };
    (map_scale_km, scale_boost)
}

/// Groups a basin's harbors by landmass, each group's ports ordered by prominence, keeping the
/// 8 landmasses with the most ports. `None` when the basin touches fewer than two landmasses.
fn landmasses_around_basin<'s>(basin_harbors: &[&'s Settlement], cell_land_comp: &[i32]) -> Option<Vec<LandmassPorts<'s>>> {
    let mut by_landmass: BTreeMap<i32, Vec<&'s Settlement>> = BTreeMap::new();
    for &h in basin_harbors {
        let lid = cell_land_comp.get(h.cell_id as usize).copied().unwrap_or(-1);
        if lid < 0 {
            continue;
        }
        by_landmass.entry(lid).or_default().push(h);
    }
    if by_landmass.len() < 2 {
        return None;
    }
    let mut landmasses: Vec<LandmassPorts<'s>> = by_landmass
        .values()
        .map(|list| {
            let mut ports = list.clone();
            ports.sort_by(|a, b| tier_weight(b).total_cmp(&tier_weight(a)).then(b.population.total_cmp(&a.population)));
            LandmassPorts { ports }
        })
        .collect();
    landmasses.sort_by_key(|a| std::cmp::Reverse(a.ports.len()));
    landmasses.truncate(8);
    Some(landmasses)
}

/// How many sea crossings two landmasses should have between them.
fn target_crossing_count(lm_a: &LandmassPorts, lm_b: &LandmassPorts, scale_boost: f64) -> f64 {
    let min_ports = lm_a.ports.len().min(lm_b.ports.len()) as f64;
    let is_major_pair = lm_a.ports.len() >= 3 && lm_b.ports.len() >= 3;
    if is_major_pair {
        crate::math::clamp_nan_lo((f64::min(5.0, (min_ports * 0.65).ceil()) * scale_boost).round(), 3.0, 8.0)
    } else {
        (f64::min(2.0, min_ports) * if scale_boost > 1.2 { 1.4 } else { 1.0 }).round().clamp(1.0, 3.0)
    }
}

/// Every pairing of the two landmasses' top 8 ports, best (most prominent, nearest) first.
fn rank_port_pairs<'s>(lm_a: &LandmassPorts<'s>, lm_b: &LandmassPorts<'s>, r: f64) -> Vec<PairCand<'s>> {
    let top_a = &lm_a.ports[..lm_a.ports.len().min(8)];
    let top_b = &lm_b.ports[..lm_b.ports.len().min(8)];
    let mut pair_cands: Vec<PairCand<'s>> = Vec::new();
    for &a in top_a {
        for &b in top_b {
            let dist = haversine_meters(a.lon, a.lat, b.lon, b.lat, r);
            let prominence = (tier_weight(a) + tier_weight(b)) * 0.5
                + (a.population + b.population).max(100.0).log10() * 0.18;
            pair_cands.push(PairCand { a, b, dist, score: prominence / dist.max(50_000.0).powf(0.55) });
        }
    }
    pair_cands.sort_by(|x, y| y.score.total_cmp(&x.score));
    pair_cands
}

/// The most sea lanes a port of this tier may have.
fn sea_lane_cap(s: &Settlement) -> usize {
    match s.administrative_tier {
        AdministrativeTier::Capital => 6,
        AdministrativeTier::Provincial => 5,
        _ => 4,
    }
}

/// How much longer than a new crossing the existing sea network may be before the crossing is
/// worth opening.
fn detour_factor_for(map_scale_km: f64) -> f64 {
    if map_scale_km >= 8000.0 {
        1.08
    } else if map_scale_km >= 5000.0 {
        1.16
    } else {
        1.26
    }
}

/// The sea crossings between two landmasses: which ports already have one, how many there are,
/// and how many path searches have been spent looking for more.
struct LandmassCrossings<'a, 's> {
    state: &'s WorldState,
    lm_a: &'a LandmassPorts<'s>,
    lm_b: &'a LandmassPorts<'s>,
    map_scale_km: f64,
    used_a: BTreeSet<u32>,
    used_b: BTreeSet<u32>,
    existing_crossings: f64,
    path_attempts: f64,
}

impl<'a, 's> LandmassCrossings<'a, 's> {
    /// Counts the sea routes already linking the two landmasses.
    fn count_existing(
        state: &'s WorldState,
        part: &RoutesEmitSeaRoute<'s>,
        lm_a: &'a LandmassPorts<'s>,
        lm_b: &'a LandmassPorts<'s>,
        map_scale_km: f64,
    ) -> Self {
        let mut used_a: BTreeSet<u32> = BTreeSet::new();
        let mut used_b: BTreeSet<u32> = BTreeSet::new();
        let mut existing_crossings = 0.0;
        for &a in &lm_a.ports {
            for &b in &lm_b.ports {
                if part.connected_pairs.contains(&pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64)) {
                    existing_crossings += 1.0;
                    used_a.insert(a.id);
                    used_b.insert(b.id);
                }
            }
        }
        Self { state, lm_a, lm_b, map_scale_km, used_a, used_b, existing_crossings, path_attempts: 0.0 }
    }

    /// Whether `cand` is unused and far enough from every used port of its landmass (`pool`).
    fn is_well_spaced(&self, cand: &Settlement, used_ids: &BTreeSet<u32>, pool: &[&Settlement]) -> bool {
        let r = self.state.meta.planet_radius_meters;
        let min_port_spacing_m = f64::max(120_000.0, (self.map_scale_km * 1000.0) * 0.075);
        for &uid in used_ids {
            if uid == cand.id {
                return false;
            }
            if let Some(other) = pool.iter().find(|p| p.id == uid) {
                if haversine_meters(cand.lon, cand.lat, other.lon, other.lat, r) < min_port_spacing_m {
                    return false;
                }
            }
        }
        true
    }

    /// Opens a sea route for the candidate port pair when both ports have room for it, it is
    /// much shorter than the existing sea network between them, and (with `require_spread`) the
    /// ports are well spaced from those already used.
    fn try_open(&mut self, part: &mut RoutesEmitSeaRoute<'s>, cand: &PairCand<'s>, require_spread: bool) {
        let state = self.state;
        let (a, b, cand_dist) = (cand.a, cand.b, cand.dist);
        let sea_key = pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64);
        if part.connected_pairs.contains(&sea_key) {
            return;
        }
        if require_spread
            && (!self.is_well_spaced(a, &self.used_a, &self.lm_a.ports)
                || !self.is_well_spaced(b, &self.used_b, &self.lm_b.ports))
        {
            return;
        }
        let deg_a = part.sea_network_adj.get(&(a.id as i64)).map_or(0, |l| l.len());
        let deg_b = part.sea_network_adj.get(&(b.id as i64)).map_or(0, |l| l.len());
        if deg_a >= sea_lane_cap(a) || deg_b >= sea_lane_cap(b) {
            return;
        }
        let detour_factor = detour_factor_for(self.map_scale_km);
        let existing_sea_dist_pre = shortest_land_network_distance(&part.sea_network_adj, a.id as i64, b.id as i64);
        if existing_sea_dist_pre <= cand_dist * detour_factor {
            return;
        }
        self.path_attempts += 1.0;
        let max_m = if existing_sea_dist_pre.is_finite() {
            (cand_dist * 3.8).min(existing_sea_dist_pre / detour_factor + 1.0)
        } else {
            cand_dist * 3.8
        };
        let Some(sea_result) = find_sea_path(
            state, SeaEnds { from_settlement: a, to_settlement: b }, &part.existing_sea_edges, max_m,
            Some(&mut part.route_scratch),
            OceanCellOverrides { start_oceans_override: None, goal_oceans_override: None },
            Some(&mut part.harbor_cache),
        ) else {
            return;
        };
        if sea_result.ocean_path.is_empty() {
            return;
        }
        if existing_sea_dist_pre <= sea_result.length_meters * detour_factor {
            return;
        }
        part.emit_sea_route(a, b, &sea_result);
        self.used_a.insert(a.id);
        self.used_b.insert(b.id);
        self.existing_crossings += 1.0;
    }
}

/// Opens sea crossings between two landmasses of one basin until they have their target number.
fn connect_landmass_pair<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    lm_a: &LandmassPorts<'s>,
    lm_b: &LandmassPorts<'s>,
    (map_scale_km, scale_boost): (f64, f64),
) {
    if lm_a.ports.len() < 2 && lm_b.ports.len() < 2 {
        return;
    }
    let target_crossings = target_crossing_count(lm_a, lm_b, scale_boost);
    let pair_cands = rank_port_pairs(lm_a, lm_b, state.meta.planet_radius_meters);
    let mut crossings = LandmassCrossings::count_existing(state, part, lm_a, lm_b, map_scale_km);
    if crossings.existing_crossings >= target_crossings {
        return;
    }

    let max_path_attempts = target_crossings * 3.0 + 4.0;
    for require_spread in [true, false] {
        for cand in &pair_cands {
            if crossings.existing_crossings >= target_crossings || crossings.path_attempts >= max_path_attempts {
                break;
            }
            crossings.try_open(part, cand, require_spread);
        }
    }
}

/// Opens inter-continental maritime trade corridors across shared ocean basins and returns the
/// world bounding-box diagonal in meters for downstream river-mouth snap tolerances.
pub(super) fn build_cross_sea_corridors<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>) -> f64 {
    let meta = &state.meta;
    let r = meta.planet_radius_meters;
    if part.harbors.len() >= 2 {
        let cell_land_comp = label_land_components(state);
        let scale = map_scale_and_boost(meta);

        let basins: Vec<Vec<&'s Settlement>> = part.harbors_by_basin.values().cloned().collect();
        for basin_harbors in &basins {
            let Some(landmasses) = landmasses_around_basin(basin_harbors, &cell_land_comp) else { continue };
            for i in 0..landmasses.len() {
                for j in i + 1..landmasses.len() {
                    connect_landmass_pair(state, part, &landmasses[i], &landmasses[j], scale);
                }
            }
        }
    }
    haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, r)
}
