# Single-Source Idiomatic WGSL Shader Suite (`bakeoff_wgsl/`)

Shared by **Contender A** (Pure-Rust WebGPU GPU-First: compute terrain, vertex-pulled lines, compute culling/label collision, RTC chunks) and **Contender B** (Pure-Rust WebGPU WASM-Tiles).

## Composition Rules
- **Render shaders concatenated after `common.wgsl`** (`format!("{COMMON_WGSL}\n{SHADER_WGSL}")`):
  `terrain_hillshade.wgsl`, `terrain_parchment.wgsl`, `polygon.wgsl`, `river_water.wgsl`, `line.wgsl`, `city_polygon.wgsl`, `city_line.wgsl`, `symbol.wgsl`, `postprocess.wgsl`, `line_pull.wgsl`, `city_line_pull.wgsl`.
- **Standalone shaders (compile directly WITHOUT `common.wgsl`)**:
  `postprocess_standalone.wgsl`, `compute_terrain.wgsl`, `compute_cull_labels.wgsl`.

## Native WebGPU Conventions & Optimizations
- **Clip space:** Native WebGPU `x ∈ [-1, 1]`, `y ∈ [-1, 1]` (`+1` top, `-1` bottom), `z ∈ [0, 1]` (`z = 0.0`).
- **Framebuffer / texture UV:** Native top-down (`uv = (0, 0)` top-left, `uv = (1, 1)` bottom-right); direct swapchain output with zero Y-flip blit.
- **`@interpolate(flat)`** on all categorical/feature metadata varyings (`polygon`, `river_water`, `line`, `line_pull`, `city_polygon`, `city_line`, `city_line_pull`, `symbol`).
- **Vertex-stage culling:** `symbol.wgsl` evaluates zoom & category visibility in `vs_main` and collapses hidden labels to `vec4(2.0, 2.0, 0.0, 1.0)` (0 `fs_main` invocations). `line_pull.wgsl` and `city_line_pull.wgsl` similarly collapse sub-threshold/degenerate segments in `vs_main`.
- **LUT arrays instead of fragment switches:** `CITY_PALETTES` (27 styles), `POLITY_COLORS` (12), `SUBDIV_SHIFTS` (6), `BIOME_COLORS` (15) use `const` + `var<private>` LUT tables with direct field reads (eliminating switch bytecode and 96-byte struct copies).
- **Precomputed 24-tap post-process directions:** `postprocess.wgsl` & `postprocess_standalone.wgsl` use `const RING_DIRS: array<vec2<f32>, 24>` (zero runtime `cos`/`sin`).
- **Pipeline specialization `override`s (backwards-compatible defaults):**
  - `terrain_hillshade.wgsl` / `terrain_parchment.wgsl`: `USE_MANUAL_BILINEAR: bool = false` (supports both `r32float` and `rgba32float`).
  - `polygon.wgsl`: `PALETTE_MODE: i32 = -1`, `AUX_MODE: i32 = -1` (`-1` = read uniform).
  - `line.wgsl` / `line_pull.wgsl`: `ROUTE_MODE`, `ROAD_PASS`, `BORDER_MODE`, `TAPER_MODE` (`i32 = -1`).
  - `city_polygon.wgsl`: `IS_SHADOW_PASS: bool = false` (shifts building footprint by `tile.params0.xy`, optionally scaled by `tier * tile.params0.z`, and renders shadow without duplicating geometry).
  - `city_line.wgsl` / `city_line_pull.wgsl`: `ROAD_PASS: i32 = -1`.
  - `symbol.wgsl`: `CLEAR_OCEAN_AUX: i32 = -1`.

---

## Shader Inventory & Entry Points

| File | Mode | Entry Points | Bind Groups |
|---|---|---|---|
| `common.wgsl` | Prelude | — | `@group(0)` Frame, `@group(1)` TileDraw |
| `terrain_hillshade.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` (+ `terrain_tex`, `terrain_samp`) |
| `terrain_parchment.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` (+ `terrain_tex`, `terrain_samp`) |
| `polygon.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` |
| `river_water.wgsl` | `+ common` | `vs_main`, `fs_river_water`, `fs_river_bar` | `@group(0)`, `@group(1)` |
| `line.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` |
| `line_pull.wgsl` | `+ common` | `vs_main`, `fs_main` (`draw(6, segs)`) | `@group(0)`, `@group(1)`, `@group(2)` (`segments`) |
| `city_polygon.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` |
| `city_line.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)` |
| `city_line_pull.wgsl` | `+ common` | `vs_main`, `fs_main` (`draw(6, segs)`) | `@group(0)`, `@group(1)`, `@group(2)` (`segments`) |
| `symbol.wgsl` | `+ common` | `vs_main`, `fs_main` | `@group(0)`, `@group(1)`, `@group(2)` (`glyph_atlas`, `glyph_samp`) |
| `postprocess.wgsl` | `+ common` | `vs_fullscreen`, `fs_coastal_shelf`, `fs_parchment_grain` | `@group(0)`, `@group(2)` (`scene_color`, `scene_aux`, `scene_samp`) |
| `postprocess_standalone.wgsl` | Standalone | `vs_fullscreen`, `fs_coastal_shelf`, `fs_parchment_grain` | `@group(0)` Frame, `@group(1)` (`scene_color`, `scene_aux`, `scene_samp`) |
| `compute_terrain.wgsl` | Standalone | `cs_terrain_tile` (`@workgroup_size(8,8,1)`) | `@group(0)` tile uniform + `r32float` storage tex, `@group(1)` 7 world SoA/CSR storage buffers |
| `compute_cull_labels.wgsl` | Standalone | `cs_cull_chunks`, `cs_clear_label_grid`, `cs_collide_labels` (`@workgroup_size(64,1,1)`) | `@group(0)` bindings `0..3` (chunks) / `4..9` (labels) |

---

## New Compute & Vertex-Pulling Binding Layouts (Contender A)

### 1. `compute_terrain.wgsl` (`dispatchWorkgroups(33, 33, 1)` -> `260×260` `r32float`)
- **`@group(0)` (per-tile dispatch):**
  - `@binding(0)` `TerrainComputeUniforms` (`uniform`, **112 B** = `7 × vec4`):
    - `bounds: vec4<f32>` `(min_lon, min_lat, max_lon, max_lat)`
    - `merc_volc: vec4<f32>` `(nx_min, ny_south, inv_span_nx, inv_span_ny)`
    - `merc_clamp: vec4<f32>` `(nx_max, ny_north, aspect_ratio, rot_quarter_turns)`
    - `tile_info: vec4<u32>` `(tile_z, tile_x, tile_y, real_cell_count)`
    - `scale_info: vec4<f32>` `(decay_cutoff, inv_decay_scale, inv_grid_lon, inv_grid_lat)`
    - `grid_bases0: vec4<u32>` `(tri_off_base, tri_ids_base, volc_off_base, volc_ids_base)`
    - `grid_bases1: vec4<u32>` `(esc_off_base, esc_ids_base, esc_rec_base_vec4, flags)` (`bit0`=volc, `bit1`=esc)
  - `@binding(1)` `out_elev: texture_storage_2d<r32float, write>` (`260×260`)
- **`@group(1)` (immutable world tables, 7 read-only storage buffers <= 8 WebGPU core limit):**
  - `@binding(0)` `cell_pos: array<vec2<f32>>` (`(lon, lat)`, 8 B/cell)
  - `@binding(1)` `cell_attrs: array<vec4<f32>>` (`(base_elev, reach, grad_lon, grad_lat)`, 16 B/cell)
  - `@binding(2)` `tri_indices: array<u32>` (`3 × tri_count`)
  - `@binding(3)` `ground_cand_offsets: array<u32>` (CSR offsets, `real_cell_count + 1`)
  - `@binding(4)` `ground_cand_ids: array<u32>` (CSR candidate cell IDs sorted by ascending slack)
  - `@binding(5)` `spatial_grid: array<u32>` (concatenated 64×64 CSR offset+id tables for triangles, volcanoes, escarpments)
  - `@binding(6)` `relief_records: array<vec4<f32>>` (packed 4× `vec4<f32>` volcano records at `0..` followed by escarpment records at `esc_rec_base_vec4`)

### 2. `line_pull.wgsl` & `city_line_pull.wgsl` (`draw(6, seg_count, 0, first_seg)` / `drawIndirect`)
- **`@group(0)`:** `FrameUniforms` (128 B).
- **`@group(1)`:** `TileDrawUniforms` (192 B; set `tile.extra.w = chunk_scale` for world-space RTC chunks, or `0.0` for standard `[0..4096]` tile space).
- **`@group(2) @binding(0)`:** `segments: array<WorldLineSegment>` (`storage, read`, **64 B / 16 f32** per segment, byte-identical to `append_run_as_clipped_segments`).

### 3. `compute_cull_labels.wgsl`
- **`cs_cull_chunks`** (`@group(0)` bindings `0..3`):
  - `@binding(0)` `CullUniforms` (`uniform`, 32 B: `view_bounds`, `zoom`, `chunk_count`, `is_indexed`, `compact_output`)
  - `@binding(1)` `chunks: array<ChunkDesc>` (`storage, read`, 48 B/chunk)
  - `@binding(2)` `out_chunk_indirect: array<u32>` (`storage, read_write`: 5 u32/chunk if indexed, 4 u32/chunk if non-indexed)
  - `@binding(3)` `chunk_visible_count: atomic<u32>` (`storage, read_write`)
- **`cs_clear_label_grid`** (`@group(0)` bindings `4, 6, 9`) & **`cs_collide_labels`** (`@group(0)` bindings `4..9`):
  - `@binding(4)` `LabelCollideUniforms` (`uniform`, 64 B)
  - `@binding(5)` `labels: array<LabelDesc>` (`storage, read`, 48 B/label, priority-sorted)
  - `@binding(6)` `occ_grid: array<atomic<u32>>` (`storage, read_write`, 1 bit per 8×8 px cell)
  - `@binding(7)` `label_vis: array<u32>` (`storage, read_write`, `0u`/`1u` per label)
  - `@binding(8)` `compacted_label_draws: array<u32>` (`storage, read_write`, 5 u32 `DrawIndexedIndirectArgs` per visible label)
  - `@binding(9)` `label_draw_count: atomic<u32>` (`storage, read_write`)

### 4. `postprocess_standalone.wgsl`
- **`@group(0) @binding(0)`:** `frame: FrameUniforms` (128 B).
- **`@group(1) @binding(0..2)`:** `scene_color`, `scene_aux`, `scene_samp` (no dummy `@group(1)` bind group!).
