//! Native Rust unit tests for Contender A (`bakeoff_webgpu_gpu`) data packing, uniform layouts,
//! alignment helpers, 64×64 triangle CSR gridding over map bounds, and tight label collision boxes.

use fmg_worldgen::bakeoff_tiles::RawMesh;
use fmg_worldgen::bakeoff_world_gpu::{
    ChunkDrawRange, ChunkKey, ChunkedLineLayer, ChunkedPolyLayer, GpuLabelRecord, WorldChunkMeta,
    WorldGpuLabels, WorldGpuScene, WorldTerrainGpuTables, ESCARPMENT_HEADER_FLOATS,
    VOLCANO_SPEC_FLOATS, WORLD_CHUNK_SCALE,
};

use crate::bakeoff_runtime::TileKey;

use super::device::{align_up, align_up_4, aligned_rgba_bytes_per_row, dynamic_ubo_stride_for};
use super::terrain_pack_gpu::{
    pack_terrain_compute_tables, swizzle_cell_attrs, TerrainComputeUniforms,
};
use super::world_pack::{
    compute_tight_label_box, pack_world_geometry, pack_world_label_descs, ChunkDesc, CullUniforms,
    LabelCollideUniforms, LabelDesc, WorldLineKind, WorldPolyKind,
};

#[test]
fn uniform_and_storage_record_sizes_match_wgsl() {
    assert_eq!(std::mem::size_of::<TerrainComputeUniforms>(), 112);
    assert_eq!(std::mem::size_of::<CullUniforms>(), 32);
    assert_eq!(std::mem::size_of::<ChunkDesc>(), 48);
    assert_eq!(std::mem::size_of::<LabelCollideUniforms>(), 64);
    assert_eq!(std::mem::size_of::<LabelDesc>(), 48);
}

#[test]
fn alignment_helpers_cover_webgpu_requirements() {
    assert_eq!(align_up(1, 256), 256);
    assert_eq!(align_up(256, 256), 256);
    assert_eq!(align_up(257, 256), 512);
    assert_eq!(align_up_4(0), 0);
    assert_eq!(align_up_4(1), 4);
    assert_eq!(align_up_4(4), 4);
    assert_eq!(align_up_4(13), 16);
    assert_eq!(aligned_rgba_bytes_per_row(1), 256);
    assert_eq!(aligned_rgba_bytes_per_row(64), 256);
    assert_eq!(aligned_rgba_bytes_per_row(65), 512);
    assert_eq!(aligned_rgba_bytes_per_row(1280), 5120);
    assert_eq!(dynamic_ubo_stride_for(112, 64), 256);
    assert_eq!(dynamic_ubo_stride_for(112, 512), 512);
}

#[test]
fn swizzle_cell_attrs_reorders_ground_to_wgsl_layout() {
    let ground = [100.0_f32, 0.5, -0.25, 4.0, -50.0, 0.1, 0.2, 8.5];
    let attrs = swizzle_cell_attrs(&ground);
    assert_eq!(attrs, vec![100.0, 4.0, 0.5, -0.25, -50.0, 8.5, 0.1, 0.2]);
}

#[test]
fn pack_terrain_compute_tables_builds_valid_csr_and_relief() {
    let mut volc_spec = vec![0.0_f32; VOLCANO_SPEC_FLOATS];
    volc_spec[0] = 0.5;
    volc_spec[1] = 0.5;
    volc_spec[2] = 0.1;
    volc_spec[20] = 1.0; // dome_enabled
    volc_spec[24] = 120.0; // dome_height

    let mut esc_hdr = vec![0.0_f32; ESCARPMENT_HEADER_FLOATS];
    esc_hdr[0] = 2.0;
    esc_hdr[14] = 85.0; // h_lip
    esc_hdr[15] = 42.0; // a_cliff

    let tables = WorldTerrainGpuTables {
        bounds: [-10.0, -5.0, 10.0, 5.0],
        tri_grid_bounds: [-12.0, -6.0, 12.0, 6.0],
        grid_dim: 64,
        cell_count: 3,
        real_cell_count: 3,
        planet_radius_m: 6_371_000.0,
        decay_scale: 1.5,
        avg_spacing: 0.5,
        volcano_transform: [1.5, 0.0, 0.2, 0.7, 2.0, -2.5, 0.0, 1.5],
        volcano_union_y: [0.0, 1.0],
        cell_pos: vec![-5.0, -2.0, 5.0, -2.0, 0.0, 3.0],
        cell_ground: vec![10.0, 0.1, 0.2, 2.0, 20.0, 0.3, 0.4, 3.0, 30.0, 0.5, 0.6, 4.0],
        cell_climate: vec![0.0; 12],
        cell_elev: vec![10.0, 20.0, 30.0],
        cell_land_mode: vec![1, 1, 1],
        ground_cand_offsets: vec![0, 1, 2, 3],
        ground_cand_ids: vec![0, 1, 2],
        tri_indices: vec![0, 1, 2],
        grid_offsets: vec![0; 64 * 64 + 1],
        grid_tris: vec![],
        cell_grid_offsets: vec![0; 64 * 64 + 1],
        cell_grid_ids: vec![],
        volcano_count: 1,
        volcano_specs: volc_spec,
        volcano_grid_offsets: vec![0; 64 * 64 + 1],
        volcano_grid_indices: vec![],
        escarpment_count: 1,
        escarpments: esc_hdr,
        escarpment_profiles: vec![0.0; 36],
        escarpment_grid_offsets: vec![0; 64 * 64 + 1],
        escarpment_grid_indices: vec![],
    };

    let packed = pack_terrain_compute_tables(&tables);
    assert_eq!(packed.cell_attrs[1], 2.0); // swizzled reach
    assert_eq!(packed.template.grid_bases1[2], 4); // esc_rec_base_vec4 after 1 volcano (4 vec4)
    assert_eq!(packed.template.grid_bases1[3], 3); // flags bit0 | bit1
    assert_eq!(packed.relief_records[15], 120.0); // dome_h
    assert_eq!(packed.relief_records[16 + 14], 42.0); // a_cliff
    assert_eq!(packed.relief_records[16 + 15], 85.0); // h_lip
    assert!(packed.template.merc_clamp[0] > packed.template.merc_volc[0]); // nx_max > nx_min
    assert!(packed.template.merc_clamp[1] < packed.template.merc_volc[1]); // ny_north < ny_south

    let u = packed.template.for_tile(TileKey::new(5, 16, 15));
    assert_eq!(u.tile_info, [5, 16, 15, 3]);
    assert_eq!(u.as_bytes().len(), 112);
}

#[test]
fn pack_world_geometry_combines_poly_and_line_ranges() {
    let chunk = WorldChunkMeta {
        key: ChunkKey { cx: 0, cy: 0 },
        origin_nx: 0.5,
        origin_ny: 0.5,
        chunk_scale: WORLD_CHUNK_SCALE as f32,
        min_nx: 0.4,
        min_ny: 0.4,
        max_nx: 0.6,
        max_ny: 0.6,
    };
    let scene = WorldGpuScene {
        world_merc_bounds: [0.0, 0.0, 1.0, 1.0],
        chunk_dim: 16,
        chunk_scale: WORLD_CHUNK_SCALE as f32,
        chunks: vec![chunk],
        map_ocean: ChunkedPolyLayer {
            vertices: vec![0.0; 18], // 3 verts
            indices: vec![0, 1, 2],
            ranges: vec![ChunkDrawRange { chunk_index: 0, first: 0, count: 3 }],
        },
        landmass: ChunkedPolyLayer {
            vertices: vec![1.0; 18], // 3 verts at base_vertex = 3
            indices: vec![0, 1, 2],
            ranges: vec![ChunkDrawRange { chunk_index: 0, first: 0, count: 3 }],
        },
        lakes: ChunkedPolyLayer::default(),
        polities: ChunkedPolyLayer::default(),
        river_water: ChunkedPolyLayer::default(),
        river_bars: ChunkedPolyLayer::default(),
        coastlines: ChunkedLineLayer {
            segments: vec![0.0; 32], // 2 segs
            ranges: vec![ChunkDrawRange { chunk_index: 0, first: 0, count: 2 }],
        },
        borders: ChunkedLineLayer::default(),
        map_frame: ChunkedLineLayer::default(),
        rivers: ChunkedLineLayer::default(),
        routes: ChunkedLineLayer {
            segments: vec![1.0; 16], // 1 seg at firstInstance = 2
            ranges: vec![ChunkDrawRange { chunk_index: 0, first: 0, count: 1 }],
        },
        rails: ChunkedLineLayer::default(),
    };
    let packed = pack_world_geometry(&scene);
    assert_eq!(packed.poly_spans[WorldPolyKind::MapOcean as usize].desc_count, 1);
    assert_eq!(packed.poly_spans[WorldPolyKind::Landmass as usize].desc_count, 1);
    assert_eq!(packed.poly_descs[1].draw_args, [3, 3, 3, 0]);
    assert_eq!(packed.line_spans[WorldLineKind::Coastlines as usize].desc_count, 1);
    assert_eq!(packed.line_spans[WorldLineKind::Routes as usize].desc_count, 1);
    assert_eq!(packed.line_descs[1].draw_args, [6, 12, 0, 0]);
    assert_eq!(packed.line_descs[1].zoom_and_inst[2], 1.0);
}

#[test]
fn tight_label_boxes_separate_city_text_from_its_own_icon() {
    // 2 quads: icon centered at [-7, -7, 7, 7], text sitting above at [-25, -26, 25, -10]
    let mesh = RawMesh {
        vertices: vec![
            0.5, 0.5, -7.0, -7.0, 0.0, 0.0, 14.0, 3.0, 20.0, 14.0,
            0.5, 0.5,  7.0, -7.0, 1.0, 0.0, 14.0, 3.0, 20.0, 14.0,
            0.5, 0.5,  7.0,  7.0, 1.0, 1.0, 14.0, 3.0, 20.0, 14.0,
            0.5, 0.5, -7.0,  7.0, 0.0, 1.0, 14.0, 3.0, 20.0, 14.0,
            0.5, 0.5, -25.0, -26.0, 0.0, 0.0, 16.0, 3.0, 10.0, 4.0,
            0.5, 0.5,  25.0, -26.0, 1.0, 0.0, 16.0, 3.0, 10.0, 4.0,
            0.5, 0.5,  25.0, -10.0, 1.0, 1.0, 16.0, 3.0, 10.0, 4.0,
            0.5, 0.5, -25.0, -10.0, 0.0, 1.0, 16.0, 3.0, 10.0, 4.0,
        ],
        indices: vec![0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
    };
    let labels = WorldGpuLabels {
        mesh,
        records: vec![
            GpuLabelRecord { anchor_nx: 0.5, anchor_ny: 0.5, half_w_px: 7.0, half_h_px: 7.0, priority: 20.0, min_zoom: 0.0, max_zoom: 11.0, category: 14, first_index: 0, index_count: 6, is_ocean_pass: 0, _pad: 0 },
            GpuLabelRecord { anchor_nx: 0.5, anchor_ny: 0.5, half_w_px: 25.0, half_h_px: 10.0, priority: 10.0, min_zoom: 0.0, max_zoom: 14.5, category: 4, first_index: 6, index_count: 6, is_ocean_pass: 0, _pad: 0 },
        ],
    };
    let icon_box = compute_tight_label_box(&labels, &labels.records[0]);
    let text_box = compute_tight_label_box(&labels, &labels.records[1]);
    assert_eq!(icon_box, [-3.0, -3.0, 3.0, 3.0]);
    assert_eq!(text_box, [-25.0, -26.0, 25.0, -10.0]);
    assert!(text_box[3] < icon_box[1]); // text sits strictly above icon!
    let (descs, tiers) = pack_world_label_descs(&labels);
    assert_eq!(descs.len(), 2);
    assert_eq!(tiers.len(), 1);
    assert_eq!(tiers[0].count, 2);
}
