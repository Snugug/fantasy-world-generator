//! Automated equivalence & performance regression tests for worldgen spatial indices,
//! sweep-line polygon cleanup, and full-resolution `seed=2026` (`32k`) generation budgets.

use fmg_worldgen::core::{
    create_prng, LandmassTemplate, RiverIslandKind, WaterbodyKind, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::biomes::generate_biomes;
use fmg_worldgen::gen::hydrology::bank_cleanup::proper_or_touch_intersect;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::ring_geom::point_in_ring;
use fmg_worldgen::gen::hydrology::sweep_intersect::{
    count_ring_intersections_sweep, find_first_open_intersection, find_first_ring_intersection,
};
use fmg_worldgen::gen::hydrology::terrain_surface::segment_intersection;
use fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex;
use fmg_worldgen::gen::polities::generate_settlements_and_polities::generate_settlements_and_polities;
use fmg_worldgen::gen::polities::rendered_dry_land::is_on_rendered_dry_land;
use fmg_worldgen::gen::routes::GenerateRoutesOpts;
use fmg_worldgen::gen::settlement_ontology::rebuild_transport_networks::{
    complete_transport_networks, generate_routes_and_economies,
};
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use std::time::Instant;

fn brute_force_is_on_rendered_dry_land(state: &WorldState, lon: f64, lat: f64) -> bool {
    if state.landmass_polygons.is_empty() {
        return true;
    }
    let mut parity = 0;
    for ring in &state.landmass_polygons {
        if point_in_ring([lon, lat], ring) {
            parity ^= 1;
        }
    }
    if parity != 1 {
        return false;
    }
    for wb in &state.waterbodies {
        if wb.kind == WaterbodyKind::Ocean {
            continue;
        }
        let mut lake_parity = 0;
        for ring in &wb.polygon_rings {
            if point_in_ring([lon, lat], ring) {
                lake_parity ^= 1;
            }
        }
        if lake_parity == 1 {
            return false;
        }
    }
    for river in &state.rivers {
        let Some(ref polys) = river.water_polygons else { continue };
        for poly in polys {
            if point_in_flat_ring(lon, lat, &poly.outer_ring) {
                let on_habitable = poly.islands.iter().enumerate().any(|(idx, isl)| {
                    let is_bar = poly
                        .island_kinds
                        .get(idx)
                        .is_some_and(|k| *k == RiverIslandKind::GravelBar);
                    !is_bar && point_in_flat_ring(lon, lat, isl)
                });
                if !on_habitable {
                    return false;
                }
            }
        }
    }
    true
}

#[test]
fn spatial_indices_match_brute_force_across_all_templates() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    for (ti, tmpl) in templates.into_iter().enumerate() {
        let overrides = WorldGenerationOverrides {
            target_cell_count: Some(4_000),
            template: Some(tmpl),
            ..Default::default()
        };
        let mut state = initial_world_state(2026.0 + ti as f64 * 17.0, &overrides);
        generate_topology(&mut state);
        generate_climate_and_hydrology(&mut state);

        let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
        let wb_idx = WaterBoundaryIndex::new(&state, m_lat);
        let b = &state.meta.bounds;
        let mut rng = create_prng(9001 + ti as u32);

        for _ in 0..500 {
            let lon = b.min_lon + (b.max_lon - b.min_lon) * rng.next();
            let lat = b.min_lat + (b.max_lat - b.min_lat) * rng.next();

            let fast_dry = is_on_rendered_dry_land(&state, lon, lat);
            let slow_dry = brute_force_is_on_rendered_dry_land(&state, lon, lat);
            assert_eq!(fast_dry, slow_dry, "dry-land mismatch on {tmpl:?} at ({lon}, {lat})");

            let mut lm_parity = false;
            for ring in &state.landmass_polygons {
                if point_in_ring([lon, lat], ring) {
                    lm_parity = !lm_parity;
                }
            }
            if !state.landmass_polygons.is_empty() {
                assert_eq!(
                    wb_idx.is_inside_landmass(&state, [lon, lat]),
                    lm_parity,
                    "WaterBoundaryIndex landmass mismatch on {tmpl:?} at ({lon}, {lat})"
                );
            }
        }
    }
}

#[test]
fn sweep_line_matches_brute_force_exact_earliest_intersection() {
    let mut rng = create_prng(424242);
    for case in 0..25 {
        let n = 40 + case * 3;
        let mut pts: Vec<Point2D> = Vec::with_capacity(n);
        for _ in 0..n {
            pts.push([(rng.next() * 10.0) as f32 as f64, (rng.next() * 10.0) as f32 as f64]);
        }

        // Brute-force open polyline earliest intersection.
        let mut bf_open = None;
        'open: for i in 0..n.saturating_sub(3) {
            for j in (i + 2)..(n - 1) {
                if let Some((t, ip)) = segment_intersection(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                    bf_open = Some((i, j, t, ip));
                    break 'open;
                }
            }
        }
        let sw_open = find_first_open_intersection(&pts);
        assert_eq!(
            bf_open.map(|(i, j, _, _)| (i, j)),
            sw_open.map(|(i, j, _, _)| (i, j)),
            "open sweep mismatch on case {case}"
        );

        // Brute-force closed ring earliest intersection + exact count.
        let mut bf_ring = None;
        let mut bf_count = 0usize;
        for i in 0..n {
            for j in (i + 2)..n {
                if i == 0 && j == n - 1 {
                    continue;
                }
                if let Some((t, ip)) =
                    proper_or_touch_intersect(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])
                {
                    if bf_ring.is_none() {
                        bf_ring = Some((i, j, t, ip));
                    }
                    bf_count += 1;
                }
            }
        }
        let sw_ring = find_first_ring_intersection(&pts);
        let sw_count = count_ring_intersections_sweep(&pts);
        assert_eq!(
            bf_ring.map(|(i, j, _, _)| (i, j)),
            sw_ring.map(|(i, j, _, _)| (i, j)),
            "ring sweep mismatch on case {case}"
        );
        assert_eq!(bf_count, sw_count, "ring intersection count mismatch on case {case}");
    }
}

#[test]
fn seed_2026_default_32k_performance_budget() {
    let t_total = Instant::now();
    let overrides = WorldGenerationOverrides {
        target_cell_count: Some(32_000),
        template: Some(LandmassTemplate::Continents),
        ..Default::default()
    };

    let t_mesh = Instant::now();
    let mut state = initial_world_state(2026.0, &overrides);
    let d_mesh = t_mesh.elapsed().as_secs_f64();

    let t_topo = Instant::now();
    generate_topology(&mut state);
    let d_topo = t_topo.elapsed().as_secs_f64();

    let t_ch = Instant::now();
    generate_climate_and_hydrology(&mut state);
    let d_ch = t_ch.elapsed().as_secs_f64();

    let t_bio = Instant::now();
    generate_biomes(&mut state);
    let d_bio = t_bio.elapsed().as_secs_f64();

    let t_pol = Instant::now();
    generate_settlements_and_polities(&mut state);
    let d_pol = t_pol.elapsed().as_secs_f64();

    let t_re = Instant::now();
    generate_routes_and_economies(&mut state, GenerateRoutesOpts { transport: Some(false) });
    let d_re_staged = t_re.elapsed().as_secs_f64();

    let t_tr = Instant::now();
    complete_transport_networks(&mut state);
    let d_transport = t_tr.elapsed().as_secs_f64();

    let d_total = t_total.elapsed().as_secs_f64();
    eprintln!(
        "[32k seed=2026] mesh={d_mesh:.3}s topo={d_topo:.3}s climate-hydrology={d_ch:.3}s \
         biomes={d_bio:.3}s polities={d_pol:.3}s routes-economies(staged)={d_re_staged:.3}s \
         complete-transport={d_transport:.3}s total={d_total:.3}s \
         (rivers={}, settlements={}, routes={}, rural_sites={})",
        state.rivers.len(),
        state.settlements.len(),
        state.routes.len(),
        state.rural_sites.as_ref().map_or(0, |v| v.len()),
    );

    assert!(!state.rivers.is_empty());
    assert!(!state.routes.is_empty());
    assert!(state.rural_sites.as_ref().is_some_and(|v| !v.is_empty()));

    #[cfg(not(debug_assertions))]
    {
        assert!(d_ch < 1.5, "climate-hydrology exceeded 1.5s release budget: {d_ch:.3}s");
        assert!(
            d_re_staged < 1.5,
            "routes-economies (staged) exceeded 1.5s release budget: {d_re_staged:.3}s"
        );
        assert!(d_total < 4.0, "full 32k worldgen exceeded 4.0s release budget: {d_total:.3}s");
    }
}

/// Even-odd point-in-ring test for a flat `[lon0, lat0, lon1, lat1, ...]` ring.
fn point_in_flat_ring(x: f64, y: f64, ring: &[f32]) -> bool {
    let n = ring.len() / 2;
    let mut inside = false;
    let mut j = n.wrapping_sub(1);
    for i in 0..n {
        let (xi, yi, xj, yj) = (ring[i * 2] as f64, ring[i * 2 + 1] as f64, ring[j * 2] as f64, ring[j * 2 + 1] as f64);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    n >= 3 && inside
}
