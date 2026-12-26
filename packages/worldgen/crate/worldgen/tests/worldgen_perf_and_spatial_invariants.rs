//! Equivalence tests for worldgen spatial indices and sweep-line polygon cleanup against brute
//! force. Generation time is held by `perf_regression_ratchet`, on units that cancel the machine's
//! speed and load; a wall-clock budget here measured the machine as much as the code.

use fmg_worldgen::core::{
    create_prng, LandmassTemplate, RiverIslandKind, WaterbodyKind, WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::hydrology::bank_cleanup::proper_or_touch_intersect;
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::hydrology::ring_geom::point_in_ring;
use fmg_worldgen::gen::hydrology::sweep_intersect::{
    count_ring_intersections_sweep, find_first_open_intersection, find_first_ring_intersection,
};
use fmg_worldgen::gen::hydrology::terrain_surface::segment_intersection;
use fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex;
use fmg_worldgen::gen::polities::rendered_dry_land::is_on_rendered_dry_land;
use fmg_worldgen::gen::spline::Point2D;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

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
            let lon = b.min_lon + (b.max_lon - b.min_lon) * rng.next_unit();
            let lat = b.min_lat + (b.max_lat - b.min_lat) * rng.next_unit();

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
            pts.push([(rng.next_unit() * 10.0) as f32 as f64, (rng.next_unit() * 10.0) as f32 as f64]);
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
