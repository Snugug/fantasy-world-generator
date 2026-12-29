//! Cartographic invariant tests for overland roads:
//! 1. Zero duplicate parallel land routes between the same settlement pair (specifically checking
//!    `Ladogorostro <-> Hanagiri` and `Novgoro <-> Zvenezhev`).
//! 2. Zero isolated `trail` holes sandwiched between two `paved-road` links along settlement chains
//!    (specifically checking `Kolensk -> Koloozernihi -> Pskostroma -> Bodara -> Volots -> Uglichev`).

use fmg_worldgen::core::{
    AdministrativeTier, LandRouteSurface, LandmassTemplate, MapAspectId, MapOrientation, Route, RouteMedium, WorldState,
};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Instant;

fn build_landscape_world(seed: u32, rotation_quarter_turns: Option<f64>) -> WorldState {
    let params = GenerateWorldParams {
        world_seed: seed,
        target_cell_count: Some(32_000),
        template: Some(LandmassTemplate::Continents),
        aspect_preset: Some(MapAspectId::R16x9),
        orientation: Some(MapOrientation::Landscape),
        rotation_quarter_turns,
        map_width_km: Some(6400.0),
        ..Default::default()
    };
    generate_world(&params, &mut |_, _| {})
}

fn settlement_name_by_id(state: &WorldState) -> HashMap<i32, String> {
    state.settlements.iter().map(|s| (s.id as i32, s.name.clone())).collect()
}

fn overland_intersettlement_routes(state: &WorldState) -> Vec<&Route> {
    state
        .routes
        .iter()
        .filter(|r| r.medium == RouteMedium::Land && r.to_rural_site_id.is_none())
        .collect()
}

/// True when `routes` for a single settlement pair `(a, b)` contain parallel branches, cycles,
/// or duplicate edges (as opposed to sequential non-overlapping sub-pieces along one simple path).
fn has_parallel_branch_or_cycle(routes: &[&Route]) -> bool {
    if routes.len() <= 1 {
        return false;
    }
    let mut adj: HashMap<u32, HashSet<u32>> = HashMap::new();
    let mut edge_seen: HashSet<(u32, u32)> = HashSet::new();
    let mut edge_count = 0usize;
    for r in routes {
        let p = r.cell_path.as_slice();
        for w in p.windows(2) {
            let (u, v) = (w[0], w[1]);
            let key = (u.min(v), u.max(v));
            if !edge_seen.insert(key) {
                return true;
            }
            adj.entry(u).or_default().insert(v);
            adj.entry(v).or_default().insert(u);
            edge_count += 1;
        }
    }
    if adj.values().any(|nbs| nbs.len() > 2) {
        return true;
    }
    // Count connected components; a forest of simple paths has `edges == vertices - components`.
    let mut visited: HashSet<u32> = HashSet::new();
    let mut components = 0usize;
    for &node in adj.keys() {
        if !visited.insert(node) {
            continue;
        }
        components += 1;
        let mut stack = vec![node];
        while let Some(c) = stack.pop() {
            for &nb in &adj[&c] {
                if visited.insert(nb) {
                    stack.push(nb);
                }
            }
        }
    }
    if edge_count + components != adj.len() {
        return true;
    }
    // Also reject if two distinct routes both connect the same pair of endpoint cells, or if two
    // separate full-span routes exist for the same settlement pair.
    let mut endpoint_pairs: HashSet<(u32, u32)> = HashSet::new();
    for r in routes {
        let p = r.cell_path.as_slice();
        if let (Some(&first), Some(&last)) = (p.first(), p.last()) {
            if !endpoint_pairs.insert((first.min(last), first.max(last))) {
                return true;
            }
        }
    }
    false
}

/// A route between a pair of settlements: its id, surface and vertex count.
type ParallelRoute = (u32, Option<LandRouteSurface>, usize);

/// Finds settlement pairs with duplicate parallel overland routes (parallel branches, cycles, or
/// multiple paths between the same pair).
fn duplicate_parallel_land_pairs(state: &WorldState) -> Vec<((i32, i32), Vec<ParallelRoute>)> {
    let mut by_pair: BTreeMap<(i32, i32), Vec<&Route>> = BTreeMap::new();
    for r in overland_intersettlement_routes(state) {
        let a = r.from_settlement_id.min(r.to_settlement_id);
        let b = r.from_settlement_id.max(r.to_settlement_id);
        if a == b || a < 0 || b < 0 {
            continue;
        }
        by_pair.entry((a, b)).or_default().push(r);
    }
    by_pair
        .into_iter()
        .filter(|(_, rs)| has_parallel_branch_or_cycle(rs))
        .map(|(pair, rs)| (pair, rs.into_iter().map(|r| (r.id, r.surface, r.cell_path.len())).collect()))
        .collect()
}

/// Finds trail routes whose endpoints BOTH have an incident paved-road link (isolated trail hole
/// sandwiched between two paved roads).
fn sandwiched_trail_holes(state: &WorldState) -> Vec<(u32, i32, i32)> {
    let land = overland_intersettlement_routes(state);
    let mut paved_incident: HashMap<i32, usize> = HashMap::new();
    for r in &land {
        if r.surface == Some(LandRouteSurface::PavedRoad) {
            *paved_incident.entry(r.from_settlement_id).or_insert(0) += 1;
            *paved_incident.entry(r.to_settlement_id).or_insert(0) += 1;
        }
    }
    land.iter()
        .filter(|r| {
            r.surface == Some(LandRouteSurface::Trail)
                && paved_incident.get(&r.from_settlement_id).copied().unwrap_or(0) > 0
                && paved_incident.get(&r.to_settlement_id).copied().unwrap_or(0) > 0
        })
        .map(|r| (r.id, r.from_settlement_id, r.to_settlement_id))
        .collect()
}

fn direct_routes_between<'a>(state: &'a WorldState, name_a: &str, name_b: &str) -> Option<Vec<&'a Route>> {
    let a = state.settlements.iter().find(|s| s.name == name_a)?;
    let b = state.settlements.iter().find(|s| s.name == name_b)?;
    let (ida, idb) = (a.id as i32, b.id as i32);
    Some(
        overland_intersettlement_routes(state)
            .into_iter()
            .filter(|r| (r.from_settlement_id == ida && r.to_settlement_id == idb) || (r.from_settlement_id == idb && r.to_settlement_id == ida))
            .collect(),
    )
}

/// Finds isolated single-segment paved roads whose endpoints have NO other paved road AND are
/// neither a rail station nor a capital/provincial seat (disconnected floating paved islands).
fn floating_paved_islands(state: &WorldState) -> Vec<(u32, i32, i32)> {
    let land = overland_intersettlement_routes(state);
    let mut paved_incident: HashMap<i32, usize> = HashMap::new();
    for r in &land {
        if r.surface == Some(LandRouteSurface::PavedRoad) {
            *paved_incident.entry(r.from_settlement_id).or_insert(0) += 1;
            *paved_incident.entry(r.to_settlement_id).or_insert(0) += 1;
        }
    }
    let mut hubs: HashSet<i32> = state
        .settlements
        .iter()
        .filter(|s| s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial)
        .map(|s| s.id as i32)
        .collect();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            hubs.insert(r.from_settlement_id);
            hubs.insert(r.to_settlement_id);
        }
    }
    land.iter()
        .filter(|r| {
            r.surface == Some(LandRouteSurface::PavedRoad)
                && paved_incident.get(&r.from_settlement_id).copied().unwrap_or(0) == 1
                && paved_incident.get(&r.to_settlement_id).copied().unwrap_or(0) == 1
                && !hubs.contains(&r.from_settlement_id)
                && !hubs.contains(&r.to_settlement_id)
        })
        .map(|r| (r.id, r.from_settlement_id, r.to_settlement_id))
        .collect()
}

fn assert_world_invariants(label: &str, state: &WorldState, elapsed_secs: f64) {
    let names = settlement_name_by_id(state);
    let land = overland_intersettlement_routes(state);
    let paved_n = land.iter().filter(|r| r.surface == Some(LandRouteSurface::PavedRoad)).count();
    let unpaved_n = land.iter().filter(|r| r.surface == Some(LandRouteSurface::UnpavedRoad)).count();
    let trail_n = land.iter().filter(|r| r.surface == Some(LandRouteSurface::Trail)).count();
    let dups = duplicate_parallel_land_pairs(state);
    let holes = sandwiched_trail_holes(state);
    let islands = floating_paved_islands(state);
    println!(
        "[{label}] ({elapsed_secs:.2}s) land_routes={} (paved={paved_n}, unpaved={unpaved_n}, trail={trail_n}) dup_parallel_pairs={} trail_holes={} floating_paved_islands={}",
        land.len(),
        dups.len(),
        holes.len(),
        islands.len()
    );
    for ((a, b), routes) in &dups {
        let na = names.get(a).map_or("?", String::as_str);
        let nb = names.get(b).map_or("?", String::as_str);
        println!("  PARALLEL DUP {na}({a}) <-> {nb}({b}): {routes:?}");
    }
    for (rid, a, b) in holes.iter().take(10) {
        let na = names.get(a).map_or("?", String::as_str);
        let nb = names.get(b).map_or("?", String::as_str);
        println!("  TRAIL HOLE route={rid}: {na}({a}) <-> {nb}({b})");
    }
    for (rid, a, b) in islands.iter().take(10) {
        let na = names.get(a).map_or("?", String::as_str);
        let nb = names.get(b).map_or("?", String::as_str);
        println!("  FLOATING PAVED ISLAND route={rid}: {na}({a}) <-> {nb}({b})");
    }
    assert!(dups.is_empty(), "{label}: found {} duplicate parallel land route pairs", dups.len());
    assert!(holes.is_empty(), "{label}: found {} sandwiched trail holes", holes.len());
    assert!(islands.is_empty(), "{label}: found {} floating disconnected paved islands", islands.len());
}

#[test]
fn overland_roads_invariants_seed_2026_and_secondary() {
    let t0 = Instant::now();
    let s2026_canon = build_landscape_world(2026, None);
    assert_world_invariants("seed=2026 rot=0", &s2026_canon, t0.elapsed().as_secs_f64());

    if let Some(nov_zven) = direct_routes_between(&s2026_canon, "Novgoro", "Zvenezhev") {
        println!("  Novgoro <-> Zvenezhev: {:?}", nov_zven.iter().map(|r| (r.id, r.surface, r.cell_path.len())).collect::<Vec<_>>());
        assert!(nov_zven.len() <= 1, "Novgoro <-> Zvenezhev must have at most 1 direct road, got {}", nov_zven.len());
    }

    let t1 = Instant::now();
    let s2026_rot180 = build_landscape_world(2026, Some(2.0));
    assert_world_invariants("seed=2026 rot=180", &s2026_rot180, t1.elapsed().as_secs_f64());

    if let Some(lado_hana) = direct_routes_between(&s2026_rot180, "Ladogorostro", "Hanagiri") {
        println!("  Ladogorostro <-> Hanagiri: {:?}", lado_hana.iter().map(|r| (r.id, r.surface, r.cell_path.len())).collect::<Vec<_>>());
        assert!(lado_hana.len() <= 1, "Ladogorostro <-> Hanagiri must have at most 1 direct road, got {}", lado_hana.len());
    }

    let chain = ["Kolensk", "Koloozernihi", "Pskostroma", "Bodara", "Volots", "Uglichev"];
    if chain.iter().all(|name| s2026_rot180.settlements.iter().any(|s| s.name == *name)) {
        let mut chain_surfaces: Vec<Option<LandRouteSurface>> = Vec::new();
        for w in chain.windows(2) {
            let rs = direct_routes_between(&s2026_rot180, w[0], w[1]).expect("expected named chain settlements");
            assert!(!rs.is_empty(), "expected direct land route between {} and {}", w[0], w[1]);
            println!("  CHAIN {} -> {}: {:?}", w[0], w[1], rs.iter().map(|r| (r.id, r.surface, r.surface_before_rail)).collect::<Vec<_>>());
            chain_surfaces.push(rs[0].surface);
        }
        let transitions = chain_surfaces.windows(2).filter(|w| w[0] != w[1]).count();
        assert!(
            transitions <= 2,
            "Kolensk..Uglichev chain must not oscillate surfaces (got {chain_surfaces:?}, {transitions} transitions)"
        );
        assert!(
            !chain_surfaces.windows(3).any(|w| w[0] == Some(LandRouteSurface::PavedRoad)
                && w[1] != Some(LandRouteSurface::PavedRoad)
                && w[2] == Some(LandRouteSurface::PavedRoad)),
            "Kolensk..Uglichev chain has a non-paved hole sandwiched between paved links: {chain_surfaces:?}"
        );
        assert!(
            !chain_surfaces.windows(3).any(|w| w[0] != Some(LandRouteSurface::PavedRoad)
                && w[1] == Some(LandRouteSurface::PavedRoad)
                && w[2] != Some(LandRouteSurface::PavedRoad)),
            "Kolensk..Uglichev chain has a floating isolated paved island: {chain_surfaces:?}"
        );
    }

    let t2 = Instant::now();
    let s42 = build_landscape_world(42, None);
    assert_world_invariants("seed=42 rot=0", &s42, t2.elapsed().as_secs_f64());
}
