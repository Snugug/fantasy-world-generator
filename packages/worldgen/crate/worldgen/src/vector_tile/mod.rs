//! Resident Rust/Rayon static vector tile compiler for the 8 static map layers:
//! - Polygons (5): `map-ocean`, `landmass`, `lakes`, `biomes`, `polities`
//! - Lines (3): `coastlines`, `borders`, `map-frame`
//!
//! Replaces JS `buildVoronoiTopology`, `extractSmoothedRegionGraph`, `clipCoastlineMouths`,
//! 8× `geojson-vt` index builds, and per-tile JS `triangulateVtPolygons` / `extrudeVtLines`.

mod coastlines;
mod flat_clip_ring;
mod line_clip;
mod poly_clip;
mod region_graph;
mod ring_group;
mod voronoi_topo;

use crate::core::{derive_seed, WaterbodyKind, WorldState};
use coastlines::{build_clipped_coastlines, StaticLineRaw};
use line_clip::{compile_static_lines_for_tile, preproject_static_lines, PreprojectedStaticLine};
use poly_clip::{clip_static_polys_for_tile, pre_triangulate_static_polys, PreTriStaticPoly, StaticPolyRaw};
use region_graph::extract_smoothed_region_graph;
use ring_group::group_rings_into_polygons;
use voronoi_topo::{build_voronoi_topology, get_lake_fill_owner};

pub struct StaticVectorTileCache {
    pub map_ocean: Vec<PreTriStaticPoly>,
    pub landmass: Vec<PreTriStaticPoly>,
    pub lakes: Vec<PreTriStaticPoly>,
    pub biomes: Vec<PreTriStaticPoly>,
    pub polities: Vec<PreTriStaticPoly>,
    pub coastlines: Vec<PreprojectedStaticLine>,
    pub borders: Vec<PreprojectedStaticLine>,
    pub map_frame: Vec<PreprojectedStaticLine>,
}

impl StaticVectorTileCache {
    pub fn build(state: &WorldState) -> Self {
        let b = &state.meta.bounds;
        let frame_ring = vec![
            [b.min_lon, b.min_lat],
            [b.max_lon, b.min_lat],
            [b.max_lon, b.max_lat],
            [b.min_lon, b.max_lat],
            [b.min_lon, b.min_lat],
        ];
        let map_ocean_raw = vec![StaticPolyRaw {
            fid: 1.0,
            cat: 0.0,
            scalar_a: 0.0,
            scalar_b: 0.0,
            rings: vec![frame_ring.clone()],
        }];
        let map_frame_raw = vec![StaticLineRaw {
            fid: 1.0,
            cat: 1.0,
            scalar_a: 1.0,
            scalar_b: 0.0,
            pts: frame_ring,
        }];

        // Build Voronoi topology + lake fill owner, then extract biomes & polities graphs in parallel.
        let (topo, fill_owner) = {
            #[cfg(feature = "parallel")]
            {
                rayon::join(|| build_voronoi_topology(state), || get_lake_fill_owner(state))
            }
            #[cfg(not(feature = "parallel"))]
            {
                (build_voronoi_topology(state), get_lake_fill_owner(state))
            }
        };

        let cells = &state.cells;
        let mut biome_precip_sum = [0.0_f64; 32];
        let mut biome_temp_sum = [0.0_f64; 32];
        let mut biome_cell_count = [0u32; 32];
        for c in 0..state.mesh.cell_count as usize {
            if cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] == -1 {
                let bi = cells.biome_id[c] as usize;
                if bi < 32 {
                    biome_precip_sum[bi] += cells.precip_mm[c] as f64;
                    biome_temp_sum[bi] += cells.temp_mean_c[c] as f64;
                    biome_cell_count[bi] += 1;
                }
            }
        }

        let biome_seed = derive_seed(state.meta.world_seed as f64, "tiles:biomes");
        let polity_seed = derive_seed(state.meta.world_seed as f64, "tiles:polities");

        let build_biomes = || {
            let g = extract_smoothed_region_graph(
                state,
                &topo,
                |c| {
                    let src = fill_owner[c];
                    if src >= 0 { cells.biome_id[src as usize] as i32 + 1 } else { 0 }
                },
                biome_seed,
            );
            let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
            regs.sort_unstable();
            let mut raw = Vec::new();
            for reg in regs {
                let biome_id = (reg - 1) as usize;
                let cnt = biome_cell_count.get(biome_id).copied().unwrap_or(0).max(1) as f64;
                let mean_p = (biome_precip_sum.get(biome_id).copied().unwrap_or(0.0) / cnt) as f32;
                let mean_t = (biome_temp_sum.get(biome_id).copied().unwrap_or(0.0) / cnt) as f32;
                for rings in &g.polygons_by_region[&reg] {
                    raw.push(StaticPolyRaw {
                        fid: (raw.len() + 1) as f32,
                        cat: biome_id as f32,
                        scalar_a: mean_p,
                        scalar_b: mean_t,
                        rings: rings.clone(),
                    });
                }
            }
            pre_triangulate_static_polys(&raw)
        };

        let build_polities_and_borders = || {
            let g = extract_smoothed_region_graph(
                state,
                &topo,
                |c| {
                    let src = fill_owner[c];
                    if src >= 0 { cells.polity_id[src as usize] as i32 } else { 0 }
                },
                polity_seed,
            );
            let mut regs: Vec<i32> = g.polygons_by_region.keys().copied().collect();
            regs.sort_unstable();
            let mut raw_polys = Vec::new();
            for pid in regs {
                for rings in &g.polygons_by_region[&pid] {
                    raw_polys.push(StaticPolyRaw {
                        fid: pid as f32,
                        cat: pid as f32,
                        scalar_a: 1.0,
                        scalar_b: 0.0,
                        rings: rings.clone(),
                    });
                }
            }
            let mut raw_borders = Vec::new();
            for ch in &g.chains {
                if !ch.is_land_border || (ch.reg_left == 0 && ch.reg_right == 0) || ch.pts.len() < 2 {
                    continue;
                }
                let pid_a = if ch.reg_left > 0 { ch.reg_left } else { ch.reg_right };
                let is_inter = ch.reg_left > 0 && ch.reg_right > 0;
                raw_borders.push(StaticLineRaw {
                    fid: (raw_borders.len() + 1) as f32,
                    cat: pid_a as f32,
                    scalar_a: if is_inter { 2.0 } else { 1.0 },
                    scalar_b: 0.0,
                    pts: ch.pts.clone(),
                });
            }
            (pre_triangulate_static_polys(&raw_polys), preproject_static_lines(&raw_borders))
        };

        let build_land_lakes_coasts = || {
            let grouped_land = group_rings_into_polygons(&state.landmass_polygons);
            let land_raw: Vec<StaticPolyRaw> = grouped_land
                .into_iter()
                .enumerate()
                .map(|(idx, rings)| StaticPolyRaw {
                    fid: (idx + 1) as f32,
                    cat: 1.0,
                    scalar_a: 1.0,
                    scalar_b: 0.0,
                    rings,
                })
                .collect();
            let mut lake_raw = Vec::new();
            for w in &state.waterbodies {
                if w.kind == WaterbodyKind::Ocean {
                    continue;
                }
                let is_salt = w.kind == WaterbodyKind::SaltwaterLake;
                for rings in group_rings_into_polygons(&w.polygon_rings) {
                    lake_raw.push(StaticPolyRaw {
                        fid: w.id as f32,
                        cat: if is_salt { 3.0 } else { 2.0 },
                        scalar_a: w.surface_elevation_meters as f32,
                        scalar_b: if is_salt { 1.0 } else { 0.0 },
                        rings,
                    });
                }
            }
            let coasts_raw = build_clipped_coastlines(state);
            (
                pre_triangulate_static_polys(&land_raw),
                pre_triangulate_static_polys(&lake_raw),
                preproject_static_lines(&coasts_raw),
            )
        };

        #[cfg(feature = "parallel")]
        let ((biomes, (polities, borders)), (landmass, lakes, coastlines)) = rayon::join(
            || rayon::join(build_biomes, build_polities_and_borders),
            build_land_lakes_coasts,
        );
        #[cfg(not(feature = "parallel"))]
        let ((biomes, (polities, borders)), (landmass, lakes, coastlines)) =
            ((build_biomes(), build_polities_and_borders()), build_land_lakes_coasts());

        Self {
            map_ocean: pre_triangulate_static_polys(&map_ocean_raw),
            landmass,
            lakes,
            biomes,
            polities,
            coastlines,
            borders,
            map_frame: preproject_static_lines(&map_frame_raw),
        }
    }

    /// Compiles all 8 static layers for tile `(z, x, y)` into one 4-byte-aligned LE binary buffer:
    /// Header: 8 pairs of `(vlen: u32, ilen: u32)` in fixed layer order:
    ///   0: `map-ocean`, 1: `landmass`, 2: `lakes`, 3: `biomes`, 4: `polities`,
    ///   5: `coastlines`, 6: `borders`, 7: `map-frame`
    /// Followed by each layer's `verts: [f32; vlen]` and `indices: [u32; ilen]`.
    pub fn compile_tile_binary(&self, z: u32, x: u32, y: u32) -> Vec<u8> {
        #[cfg(feature = "parallel")]
        let ((p0, p1, p2), ((p3, p4), (l0, l1, l2))) = rayon::join(
            || {
                (
                    clip_static_polys_for_tile(&self.map_ocean, z, x, y),
                    clip_static_polys_for_tile(&self.landmass, z, x, y),
                    clip_static_polys_for_tile(&self.lakes, z, x, y),
                )
            },
            || {
                rayon::join(
                    || {
                        (
                            clip_static_polys_for_tile(&self.biomes, z, x, y),
                            clip_static_polys_for_tile(&self.polities, z, x, y),
                        )
                    },
                    || {
                        (
                            compile_static_lines_for_tile(&self.coastlines, z, x, y),
                            compile_static_lines_for_tile(&self.borders, z, x, y),
                            compile_static_lines_for_tile(&self.map_frame, z, x, y),
                        )
                    },
                )
            },
        );
        #[cfg(not(feature = "parallel"))]
        let ((p0, p1, p2), ((p3, p4), (l0, l1, l2))) = (
            (
                clip_static_polys_for_tile(&self.map_ocean, z, x, y),
                clip_static_polys_for_tile(&self.landmass, z, x, y),
                clip_static_polys_for_tile(&self.lakes, z, x, y),
            ),
            (
                (
                    clip_static_polys_for_tile(&self.biomes, z, x, y),
                    clip_static_polys_for_tile(&self.polities, z, x, y),
                ),
                (
                    compile_static_lines_for_tile(&self.coastlines, z, x, y),
                    compile_static_lines_for_tile(&self.borders, z, x, y),
                    compile_static_lines_for_tile(&self.map_frame, z, x, y),
                ),
            ),
        );

        let pairs: [(&[f32], &[u32]); 8] = [
            (&p0.verts, &p0.indices),
            (&p1.verts, &p1.indices),
            (&p2.verts, &p2.indices),
            (&p3.verts, &p3.indices),
            (&p4.verts, &p4.indices),
            (&l0.verts, &l0.indices),
            (&l1.verts, &l1.indices),
            (&l2.verts, &l2.indices),
        ];

        let total_words: usize = 16 + pairs.iter().map(|(v, i)| v.len() + i.len()).sum::<usize>();
        let mut out = Vec::with_capacity(total_words * 4);
        for &(v, i) in &pairs {
            out.extend_from_slice(&(v.len() as u32).to_le_bytes());
            out.extend_from_slice(&(i.len() as u32).to_le_bytes());
        }
        for &(v, i) in &pairs {
            for &f in v {
                out.extend_from_slice(&f.to_le_bytes());
            }
            for &idx in i {
                out.extend_from_slice(&idx.to_le_bytes());
            }
        }
        out
    }
}
