// GPU Compute Chunk Frustum Culling (`cs_cull_chunks`) & Priority-Ordered Screen-Space Label
// Collision (`cs_clear_label_grid`, `cs_collide_labels`) for Contender A.
// Standalone compute shader (do NOT concatenate `common.wgsl`).
// Uses non-overlapping `@group(0)` bindings so each entry point binds ONLY what it statically uses:
//   - `cs_cull_chunks`:      @group(0) @binding(0..3)
//   - `cs_clear_label_grid`: @group(0) @binding(4), @binding(6), @binding(9)
//   - `cs_collide_labels`:   @group(0) @binding(4..9)

// --- Part 1: Chunk AABB Frustum Culling (`cs_cull_chunks`) ---

struct CullUniforms {
  view_bounds: vec4<f32>, // (min_nx, min_ny, max_nx, max_ny) visible Mercator viewport
  zoom: f32,
  chunk_count: u32,
  is_indexed: u32,        // 1u = DrawIndexedIndirectArgs (5 u32), 0u = DrawIndirectArgs (4 u32)
  compact_output: u32,    // 0u = in-place (instanceCount=0 if culled), 1u = compacted append
};

struct ChunkDesc {
  aabb: vec4<f32>,          // (min_nx, min_ny, max_nx, max_ny)
  zoom_and_inst: vec4<f32>, // (min_zoom, max_zoom, base_instance_count, 0.0)
  draw_args: vec4<u32>,     // (index_or_vert_count, first_idx_or_vert, base_vertex_bits, first_instance)
};

@group(0) @binding(0) var<uniform> cull_u: CullUniforms;
@group(0) @binding(1) var<storage, read> chunks: array<ChunkDesc>;
@group(0) @binding(2) var<storage, read_write> out_chunk_indirect: array<u32>;
@group(0) @binding(3) var<storage, read_write> chunk_visible_count: atomic<u32>;

@compute @workgroup_size(64, 1, 1)
fn cs_cull_chunks(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= cull_u.chunk_count) {
    return;
  }
  let c = chunks[idx];
  let vb = cull_u.view_bounds;
  let in_frustum = c.aabb.z >= vb.x && c.aabb.x <= vb.z && c.aabb.w >= vb.y && c.aabb.y <= vb.w;
  let in_zoom = cull_u.zoom >= c.zoom_and_inst.x && cull_u.zoom <= c.zoom_and_inst.y;
  let visible = in_frustum && in_zoom;
  let base_inst = max(1u, u32(c.zoom_and_inst.z + 0.5));
  let inst_count = select(0u, base_inst, visible);

  if (cull_u.compact_output != 0u) {
    if (!visible) {
      return;
    }
    let slot = atomicAdd(&chunk_visible_count, 1u);
    if (cull_u.is_indexed != 0u) {
      let b = slot * 5u;
      out_chunk_indirect[b] = c.draw_args.x;
      out_chunk_indirect[b + 1u] = inst_count;
      out_chunk_indirect[b + 2u] = c.draw_args.y;
      out_chunk_indirect[b + 3u] = c.draw_args.z;
      out_chunk_indirect[b + 4u] = c.draw_args.w;
    } else {
      let b = slot * 4u;
      out_chunk_indirect[b] = c.draw_args.x;
      out_chunk_indirect[b + 1u] = inst_count;
      out_chunk_indirect[b + 2u] = c.draw_args.y;
      out_chunk_indirect[b + 3u] = c.draw_args.w;
    }
    return;
  }

  if (visible) {
    atomicAdd(&chunk_visible_count, 1u);
  }
  if (cull_u.is_indexed != 0u) {
    let b = idx * 5u;
    out_chunk_indirect[b] = c.draw_args.x;
    out_chunk_indirect[b + 1u] = inst_count;
    out_chunk_indirect[b + 2u] = c.draw_args.y;
    out_chunk_indirect[b + 3u] = c.draw_args.z;
    out_chunk_indirect[b + 4u] = c.draw_args.w;
  } else {
    let b = idx * 4u;
    out_chunk_indirect[b] = c.draw_args.x;
    out_chunk_indirect[b + 1u] = inst_count;
    out_chunk_indirect[b + 2u] = c.draw_args.y;
    out_chunk_indirect[b + 3u] = c.draw_args.w;
  }
}

// --- Part 2: Screen-Space 8x8 px Bitmask Grid Label Collision (`cs_collide_labels`) ---

struct LabelCollideUniforms {
  cam_center_world: vec4<f32>, // (center_nx, center_ny, world_px, zoom)
  viewport_pad: vec4<f32>,     // (viewport_w_css, viewport_h_css, cell_px [8.0], box_pad_px)
  grid_dims: vec4<u32>,        // (grid_cols, grid_rows, occ_words, total_labels)
  tier_range: vec4<u32>,       // (tier_start, tier_count, write_indirect [0|1], _pad)
};

// 48-byte label collision record (pre-sorted by descending priority on CPU at world load).
struct LabelDesc {
  anchor_cat: vec4<f32>, // (anchor_nx, anchor_ny, category, priority)
  box_px: vec4<f32>,     // (min_off_x, min_off_y, max_off_x, max_off_y) in CSS px at scale 1.0
  draw_args: vec4<u32>,  // (index_count, first_index, base_vertex_bits, first_instance)
};

@group(0) @binding(4) var<uniform> lbl_u: LabelCollideUniforms;
@group(0) @binding(5) var<storage, read> labels: array<LabelDesc>;
@group(0) @binding(6) var<storage, read_write> occ_grid: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> label_vis: array<u32>;
@group(0) @binding(8) var<storage, read_write> compacted_label_draws: array<u32>;
@group(0) @binding(9) var<storage, read_write> label_draw_count: atomic<u32>;

fn label_zoom_visible(cat: f32, z: f32) -> bool {
  let is_macro_text = 1.0 - step(4.5, cat);
  let is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  let is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  let is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  let is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  let is_ward = step(19.5, cat) * (1.0 - step(20.5, cat));
  let is_landmark = step(20.5, cat) * (1.0 - step(29.5, cat));
  let is_volc_text = step(29.5, cat) * (1.0 - step(31.5, cat));
  let is_volc_icon = step(31.5, cat) * (1.0 - step(39.5, cat));
  let is_rural_text = step(39.5, cat) * (1.0 - step(45.5, cat));
  let is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  let is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  let is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  let visible =
    is_macro_text * (1.0 - step(14.5, z)) +
    is_realm +
    is_province * step(4.8, z) * (1.0 - step(12.5, z)) +
    is_municipality * step(5.8, z) * (1.0 - step(13.5, z)) +
    is_burg_icon * (1.0 - step(11.0, z)) +
    is_ward * step(14.0, z) +
    is_landmark * step(15.0, z) +
    is_volc_text +
    is_volc_icon +
    is_rural_text * step(6.5, z) * (1.0 - step(14.0, z)) +
    is_rural_icon * (1.0 - step(14.0, z)) +
    is_natural_text * step(4.0, z) +
    is_natural_icon;
  return visible >= 0.5;
}

fn label_zoom_scale(cat: f32, z: f32) -> f32 {
  let is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  let is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  let is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  let is_micro = step(19.5, cat) * (1.0 - step(29.5, cat));
  let is_regional = step(29.5, cat);

  let settlement_s = mix(1.0, 1.48, smoothstep(4.0, 12.0, z));
  let realm_s = mix(1.0, 1.38, smoothstep(3.5, 8.0, z));
  let prov_s = mix(1.0, 1.34, smoothstep(4.0, 10.0, z));
  let muni_s = mix(1.0, 1.34, smoothstep(5.5, 12.0, z));
  let micro_s = mix(1.0, 1.38, smoothstep(13.5, 18.0, z));
  return mix(
    mix(mix(mix(mix(settlement_s, realm_s, is_realm), prov_s, is_province), muni_s, is_municipality), micro_s, is_micro),
    settlement_s,
    is_regional
  );
}

// Clears the 8x8 px occupancy bitmask grid and resets compacted indirect draw counter to 0.
@compute @workgroup_size(64, 1, 1)
fn cs_clear_label_grid(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x == 0u) {
    atomicStore(&label_draw_count, 0u);
  }
  if (gid.x < lbl_u.grid_dims.z) {
    atomicStore(&occ_grid[gid.x], 0u);
  }
}

// Priority-ordered screen-space collision pass. Dispatch per priority tier (highest priority first)
// or across the full list (`tier_start = 0, tier_count = total_labels`).
@compute @workgroup_size(64, 1, 1)
fn cs_collide_labels(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= lbl_u.tier_range.y) {
    return;
  }
  let idx = lbl_u.tier_range.x + gid.x;
  if (idx >= lbl_u.grid_dims.w) {
    return;
  }

  let lbl = labels[idx];
  let cat = lbl.anchor_cat.z;
  let z = lbl_u.cam_center_world.w;
  if (!label_zoom_visible(cat, z)) {
    label_vis[idx] = 0u;
    return;
  }

  let vp_w = lbl_u.viewport_pad.x;
  let vp_h = lbl_u.viewport_pad.y;
  let sx = (lbl.anchor_cat.x - lbl_u.cam_center_world.x) * lbl_u.cam_center_world.z + vp_w * 0.5;
  let sy = (lbl.anchor_cat.y - lbl_u.cam_center_world.y) * lbl_u.cam_center_world.z + vp_h * 0.5;

  let sc = label_zoom_scale(cat, z);
  let pad = lbl_u.viewport_pad.w;
  let x0 = sx + lbl.box_px.x * sc - pad;
  let y0 = sy + lbl.box_px.y * sc - pad;
  let x1 = sx + lbl.box_px.z * sc + pad;
  let y1 = sy + lbl.box_px.w * sc + pad;

  if (x1 < 0.0 || x0 > vp_w || y1 < 0.0 || y0 > vp_h) {
    label_vis[idx] = 0u;
    return;
  }

  let cell_px = max(lbl_u.viewport_pad.z, 1.0);
  let cols = lbl_u.grid_dims.x;
  let rows = lbl_u.grid_dims.y;
  let cx0 = u32(clamp(i32(floor(x0 / cell_px)), 0, i32(cols) - 1));
  let cy0 = u32(clamp(i32(floor(y0 / cell_px)), 0, i32(rows) - 1));
  let cx1 = u32(clamp(i32(floor(x1 / cell_px)), 0, i32(cols) - 1));
  let cy1 = u32(clamp(i32(floor(y1 / cell_px)), 0, i32(rows) - 1));

  // Phase 1: read-only fast reject if any covered 8x8 px cell is already occupied.
  for (var cy = cy0; cy <= cy1; cy = cy + 1u) {
    let row_base = cy * cols;
    for (var cx = cx0; cx <= cx1; cx = cx + 1u) {
      let bit_idx = row_base + cx;
      let word = bit_idx >> 5u;
      let mask = 1u << (bit_idx & 31u);
      if ((atomicLoad(&occ_grid[word]) & mask) != 0u) {
        label_vis[idx] = 0u;
        return;
      }
    }
  }

  // Phase 2: atomic claim starting at center cell for deterministic tie-breaking within a tier.
  let c_bit = ((cy0 + cy1) >> 1u) * cols + ((cx0 + cx1) >> 1u);
  let c_prev = atomicOr(&occ_grid[c_bit >> 5u], 1u << (c_bit & 31u));
  if ((c_prev & (1u << (c_bit & 31u))) != 0u) {
    label_vis[idx] = 0u;
    return;
  }
  for (var cy = cy0; cy <= cy1; cy = cy + 1u) {
    let row_base = cy * cols;
    for (var cx = cx0; cx <= cx1; cx = cx + 1u) {
      let bit_idx = row_base + cx;
      atomicOr(&occ_grid[bit_idx >> 5u], 1u << (bit_idx & 31u));
    }
  }

  label_vis[idx] = 1u;
  if (lbl_u.tier_range.z != 0u && lbl.draw_args.x > 0u) {
    let slot = atomicAdd(&label_draw_count, 1u);
    let b = slot * 5u;
    compacted_label_draws[b] = lbl.draw_args.x;      // indexCount
    compacted_label_draws[b + 1u] = 1u;              // instanceCount
    compacted_label_draws[b + 2u] = lbl.draw_args.y; // firstIndex
    compacted_label_draws[b + 3u] = lbl.draw_args.z; // baseVertex
    compacted_label_draws[b + 4u] = lbl.draw_args.w; // firstInstance
  }
}
