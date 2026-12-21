//! Lazy on-demand world polygon overlays (`biomes`, `provinces`+`province-borders`,
//! `municipalities`+`municipality-borders`, `land-use`, `seismic-zones`) partitioned into
//! the shared 16×16 RTC `WorldChunkGrid`.

use super::overlay_chains::extract_smoothed_region_graph;
use super::overlay_voronoi::{OverlayVoronoi, Pt};
use super::world_scene::{ChunkedLineLayer, ChunkedPolyLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{finalize_buckets, pack_polyline_uniform};
use super::world_scene_polys::build_raw_poly_layer;
use crate::bakeoff_tiles::line_extrude::DEFAULT_MAX_MITER;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{derive_seed, WorldState};
use rustc_hash::FxHashMap;

fn pack_border_chains(grid: &mut WorldChunkGrid, borders: &[(f32, f32, &[Pt])]) -> ChunkedLineLayer {
    if borders.is_empty() {
        return ChunkedLineLayer::default();
    }
    let miter = DEFAULT_MAX_MITER as f32;
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];
    let (mut nx, mut ny) = (Vec::new(), Vec::new());
    for &(fid, cat, pts) in borders {
        nx.clear();
        ny.clear();
        for &[lon, lat] in pts {
            let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
            nx.push(mx);
            ny.push(my);
        }
        pack_polyline_uniform(grid, &mut buckets, &nx, &ny, [fid, cat, 1.0, 0.0], miter);
    }
    finalize_buckets(buckets)
}

pub(super) fn build_biomes_overlay(
    state: &WorldState,
    vor: &OverlayVoronoi,
    world_bounds: [f64; 4],
) -> ChunkedPolyLayer {
    let cells = &state.cells;
    let (mut p_sum, mut t_sum, mut cnt) = ([0.0_f64; 32], [0.0_f64; 32], [0u32; 32]);
    for c in 0..state.mesh.cell_count as usize {
        if cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] == -1 {
            let bi = cells.biome_id[c] as usize;
            if bi < 32 {
                p_sum[bi] += f64::from(cells.precip_mm[c]);
                t_sum[bi] += f64::from(cells.temp_mean_c[c]);
                cnt[bi] += 1;
            }
        }
    }
    let seed = derive_seed(state.meta.world_seed as f64, "tiles:biomes");
    let g = extract_smoothed_region_graph(
        state,
        vor,
        |c| {
            let src = vor.fill_owner[c];
            if src >= 0 { cells.biome_id[src as usize] as i32 + 1 } else { 0 }
        },
        seed,
    );
    let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
    regs.sort_unstable();
    let mut raw = Vec::new();
    for reg in regs {
        let bi = (reg - 1) as usize;
        let denom = f64::from(cnt.get(bi).copied().unwrap_or(0).max(1));
        let mp = (p_sum.get(bi).copied().unwrap_or(0.0) / denom) as f32;
        let mt = (t_sum.get(bi).copied().unwrap_or(0.0) / denom) as f32;
        for rings in &g.polygons_by_region[&reg] {
            raw.push(([(raw.len() + 1) as f32, bi as f32, mp, mt], rings.clone()));
        }
    }
    let mut grid = WorldChunkGrid::new(world_bounds);
    build_raw_poly_layer(&mut grid, &raw)
}

pub(super) fn build_provinces_overlay(
    state: &WorldState,
    vor: &OverlayVoronoi,
    world_bounds: [f64; 4],
) -> (ChunkedPolyLayer, ChunkedLineLayer) {
    if state.provinces.is_empty() || state.mesh.cell_count == 0 {
        return (ChunkedPolyLayer::default(), ChunkedLineLayer::default());
    }
    let by_id: FxHashMap<u32, (u32, u32)> = state.provinces.iter().map(|p| (p.id, (p.polity_id, p.tint_index))).collect();
    let seed = derive_seed(state.meta.world_seed as f64, "tiles:polities");
    let g = extract_smoothed_region_graph(
        state,
        vor,
        |c| {
            let src = vor.fill_owner[c];
            if src >= 0 { state.cells.province_id[src as usize] as i32 } else { 0 }
        },
        seed,
    );
    let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
    regs.sort_unstable();
    let mut raw_polys = Vec::new();
    for pid in regs {
        let Some(&(polity_id, tint)) = by_id.get(&(pid as u32)) else { continue };
        for rings in &g.polygons_by_region[&pid] {
            raw_polys.push(([pid as f32, polity_id as f32, tint as f32, pid as f32], rings.clone()));
        }
    }
    let mut borders = Vec::new();
    for ch in &g.chains {
        if !ch.is_land_border || ch.reg_left <= 0 || ch.reg_right <= 0 || ch.pts.len() < 2 {
            continue;
        }
        let (Some(&(pol_l, _)), Some(&(pol_r, _))) = (by_id.get(&(ch.reg_left as u32)), by_id.get(&(ch.reg_right as u32))) else {
            continue;
        };
        if pol_l == pol_r {
            borders.push(((borders.len() + 1) as f32, pol_l as f32, ch.pts.as_slice()));
        }
    }
    let mut grid = WorldChunkGrid::new(world_bounds);
    let polys = build_raw_poly_layer(&mut grid, &raw_polys);
    let lines = pack_border_chains(&mut grid, &borders);
    (polys, lines)
}

pub(super) fn build_municipalities_overlay(
    state: &WorldState,
    vor: &OverlayVoronoi,
    world_bounds: [f64; 4],
) -> (ChunkedPolyLayer, ChunkedLineLayer) {
    if state.municipalities.is_empty() || state.mesh.cell_count == 0 {
        return (ChunkedPolyLayer::default(), ChunkedLineLayer::default());
    }
    let by_id: FxHashMap<u32, (u32, u32, u32)> =
        state.municipalities.iter().map(|m| (m.id, (m.polity_id, m.province_id, m.tint_index))).collect();
    let seed = derive_seed(state.meta.world_seed as f64, "tiles:polities");
    let g = extract_smoothed_region_graph(
        state,
        vor,
        |c| {
            let src = vor.fill_owner[c];
            if src >= 0 { state.cells.municipality_id[src as usize] as i32 } else { 0 }
        },
        seed,
    );
    let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
    regs.sort_unstable();
    let mut raw_polys = Vec::new();
    for mid in regs {
        let Some(&(polity_id, _, tint)) = by_id.get(&(mid as u32)) else { continue };
        for rings in &g.polygons_by_region[&mid] {
            raw_polys.push(([mid as f32, polity_id as f32, tint as f32, mid as f32], rings.clone()));
        }
    }
    let mut borders = Vec::new();
    for ch in &g.chains {
        if !ch.is_land_border || ch.reg_left <= 0 || ch.reg_right <= 0 || ch.pts.len() < 2 {
            continue;
        }
        let (Some(&(pol_l, prov_l, _)), Some(&(_, prov_r, _))) =
            (by_id.get(&(ch.reg_left as u32)), by_id.get(&(ch.reg_right as u32)))
        else {
            continue;
        };
        if prov_l == prov_r {
            borders.push(((borders.len() + 1) as f32, pol_l as f32, ch.pts.as_slice()));
        }
    }
    let mut grid = WorldChunkGrid::new(world_bounds);
    let polys = build_raw_poly_layer(&mut grid, &raw_polys);
    let lines = pack_border_chains(&mut grid, &borders);
    (polys, lines)
}

pub(super) fn build_land_use_overlay(state: &WorldState, vor: &OverlayVoronoi, wb: [f64; 4]) -> ChunkedPolyLayer {
    let Some(ref lu) = state.cells.rural_land_use else {
        return ChunkedPolyLayer::default();
    };
    if lu.len() != state.mesh.cell_count as usize || !lu.iter().any(|&v| v > 0) {
        return ChunkedPolyLayer::default();
    }
    let seed = derive_seed(state.meta.world_seed as f64, "tiles:land-use");
    let g = extract_smoothed_region_graph(
        state,
        vor,
        |c| {
            let src = vor.fill_owner[c];
            if src >= 0 { i32::from(lu[src as usize]) } else { 0 }
        },
        seed,
    );
    let mut raw = Vec::new();
    for code in 1..=8 {
        if let Some(polys) = g.polygons_by_region.get(&code) {
            for rings in polys {
                raw.push(([(raw.len() + 1) as f32, code as f32, code as f32 / 8.0, 0.0], rings.clone()));
            }
        }
    }
    let mut grid = WorldChunkGrid::new(wb);
    build_raw_poly_layer(&mut grid, &raw)
}

pub(super) fn build_seismic_zones_overlay(state: &WorldState, vor: &OverlayVoronoi, wb: [f64; 4]) -> ChunkedPolyLayer {
    let n = state.mesh.cell_count as usize;
    let haz = &state.cells.seismic_hazard[..];
    if n == 0 || haz.len() != n {
        return ChunkedPolyLayer::default();
    }
    let mut any = false;
    let mut bands = vec![0i32; n];
    for c in 0..n {
        let b = if haz[c] >= 190 { 3 } else if haz[c] >= 125 { 2 } else if haz[c] >= 65 { 1 } else { 0 };
        if b > 0 {
            bands[c] = b;
            any = true;
        }
    }
    if !any {
        return ChunkedPolyLayer::default();
    }
    let seed = derive_seed(state.meta.world_seed as f64, "tiles:seismic-zones");
    let g = extract_smoothed_region_graph(state, vor, |c| bands[c], seed);
    let mut raw = Vec::new();
    for band in 1..=3 {
        if let Some(polys) = g.polygons_by_region.get(&band) {
            for rings in polys {
                raw.push(([(raw.len() + 1) as f32, band as f32, band as f32 / 3.0, 0.0], rings.clone()));
            }
        }
    }
    let mut grid = WorldChunkGrid::new(wb);
    build_raw_poly_layer(&mut grid, &raw)
}
