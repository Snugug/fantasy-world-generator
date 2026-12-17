//! Claims about the fill triangles of real world polygons (land, lakes, river water): across the
//! templates, a point lies in exactly one triangle when it is inside the polygon's rings (a ray from
//! it crosses them an odd number of times) and in none when it is outside.

use fmg_worldgen::core::{LandmassTemplate, WorldGenerationOverrides, WorldState};
use fmg_worldgen::gen::hydrology::generate_climate_and_hydrology::generate_climate_and_hydrology;
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use fmg_worldgen::polygon_fill::{fill_triangles, FillScratch};

fn build_world(seed: u32, template: LandmassTemplate) -> WorldState {
    let overrides = WorldGenerationOverrides { target_cell_count: Some(8_000), template: Some(template), ..Default::default() };
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    generate_climate_and_hydrology(&mut state);
    state
}

type Ring = Vec<[f64; 2]>;

fn flat_ring(flat: &[f32]) -> Ring {
    flat.as_chunks::<2>().0.iter().map(|&[x, y]| [x as f64, y as f64]).collect()
}

/// Every polygon of the world as its rings: all land rings as one, each lake, each river's water.
fn world_polygons(state: &WorldState) -> Vec<Vec<Ring>> {
    let mut polys = vec![state.landmass_polygons.clone()];
    polys.extend(state.waterbodies.iter().filter(|w| !w.polygon_rings.is_empty()).map(|w| w.polygon_rings.clone()));
    for poly in state.rivers.iter().filter_map(|r| r.water_polygons.as_ref()).flatten() {
        let mut rings = vec![flat_ring(&poly.outer_ring)];
        rings.extend(poly.islands.iter().map(|i| flat_ring(i)));
        polys.push(rings);
    }
    polys
}

fn inside_rings(rings: &[Ring], p: [f64; 2]) -> bool {
    let mut odd = false;
    for ring in rings {
        for (i, &a) in ring.iter().enumerate() {
            let b = ring[(i + ring.len() - 1) % ring.len()];
            if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
                odd = !odd;
            }
        }
    }
    odd
}

fn in_triangle(t: [[f64; 2]; 3], p: [f64; 2]) -> bool {
    let side = |a: [f64; 2], b: [f64; 2]| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    side(t[0], t[1]) > 0.0 && side(t[1], t[2]) > 0.0 && side(t[2], t[0]) > 0.0
}

/// Sample points on a jittered 48×48 grid over the rings' box where the triangle count covering
/// the point is not 1 inside the rings or not 0 outside them.
fn coverage_errors(rings: &[Ring], seed: &mut u64) -> usize {
    let pts: Vec<[f64; 2]> = rings.concat();
    let mut starts = Vec::new();
    for r in &rings[..rings.len() - 1] {
        starts.push(starts.last().copied().unwrap_or(0) + r.len());
    }
    let tris: Vec<[[f64; 2]; 3]> = fill_triangles(&pts, &starts, &mut FillScratch::default()).iter().map(|t| t.map(|i| pts[i as usize])).collect();
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in &pts {
        lo = [lo[0].min(p[0]), lo[1].min(p[1])];
        hi = [hi[0].max(p[0]), hi[1].max(p[1])];
    }
    let mut rand = || {
        *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (*seed >> 11) as f64 / (1u64 << 53) as f64
    };
    let n = 48;
    let mut errors = 0;
    for k in 0..n * n {
        let fx = ((k % n) as f64 + rand()) / n as f64;
        let fy = ((k / n) as f64 + rand()) / n as f64;
        let p = [lo[0] + (hi[0] - lo[0]) * fx, lo[1] + (hi[1] - lo[1]) * fy];
        let covered = tris.iter().filter(|&&t| in_triangle(t, p)).count();
        if covered != usize::from(inside_rings(rings, p)) {
            errors += 1;
        }
    }
    errors
}

#[test]
fn land_lake_and_river_fills_cover_their_polygons_exactly() {
    let templates = [
        LandmassTemplate::Continents,
        LandmassTemplate::Pangea,
        LandmassTemplate::Archipelago,
        LandmassTemplate::Shattered,
        LandmassTemplate::Mediterranean,
    ];
    let mut seed = 2026u64;
    for (k, template) in templates.into_iter().enumerate() {
        let state = build_world(2026 + k as u32, template);
        let polys = world_polygons(&state);
        assert!(polys.len() > 3, "{template:?} has land, lakes and rivers");
        let bad: Vec<(usize, usize)> =
            polys.iter().enumerate().map(|(i, rings)| (i, coverage_errors(rings, &mut seed))).filter(|&(_, e)| e > 0).collect();
        assert!(bad.is_empty(), "{template:?}: polygons (index, uncovered or doubly covered samples): {bad:?}");
    }
}
