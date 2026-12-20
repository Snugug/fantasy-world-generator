// Candidate A GPU Compute Shader: Parallel Polyline Segment Extrusion.
// Dispatched at @workgroup_size(64) over compact 16-float ClippedSegment records.
// Writes 4 vertices x 10 floats (40 B stride) directly into a VERTEX | STORAGE buffer
// and 6 u32 indices directly into an INDEX | STORAGE buffer (zero CPU readback).

struct LineExtrudeParams {
  segment_count: u32,
  stride_x: u32, // workgroups_x * 64u for 2D dispatch fallback on huge buffers
  _pad0: u32,
  _pad1: u32,
};

// Matches `CLIPPED_SEGMENT_FLOATS = 16` in `bakeoff_tiles/line_extrude.rs`:
//   v0: (x0, y0, x1, y1)
//   v1: (dist0, dist1, fid, cat)
//   v2: (scalar_a, scalar_b, join_prev_x, join_prev_y)
//   v3: (join_next_x, join_next_y, flags, max_miter)
struct ClippedSegment {
  v0: vec4<f32>,
  v1: vec4<f32>,
  v2: vec4<f32>,
  v3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: LineExtrudeParams;
@group(0) @binding(1) var<storage, read> segments: array<ClippedSegment>;
@group(0) @binding(2) var<storage, read_write> out_verts: array<f32>;
@group(0) @binding(3) var<storage, read_write> out_indices: array<u32>;

const SEG_FLAG_HAS_PREV: u32 = 1u;
const SEG_FLAG_HAS_NEXT: u32 = 2u;

fn left_normal(dir: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(-dir.y, dir.x);
}

fn compute_join_extrude(d1: vec2<f32>, d2: vec2<f32>, n_seg: vec2<f32>, max_miter: f32) -> vec2<f32> {
  let n1 = left_normal(d1);
  let n2 = left_normal(d2);
  let dot_turn = dot(d1, d2);
  if (dot_turn <= -0.25) {
    return n_seg;
  }
  let m = n1 + n2;
  let m_len = length(m);
  if (m_len < 1e-4) {
    return n_seg;
  }
  let mid = m / m_len;
  let limit = max(max_miter, 1.0);
  let clamped_limit = select(min(limit, 1.4), limit, dot_turn >= 0.7);
  let denom = max(dot(mid, n_seg), 1.0 / clamped_limit);
  let scale = min(1.0 / denom, clamped_limit);
  return mid * scale;
}

fn write_vertex(
  v_idx: u32,
  pos: vec2<f32>,
  extrude: vec2<f32>,
  dist_along: f32,
  side: f32,
  fmeta: vec4<f32>,
) {
  let o = v_idx * 10u;
  out_verts[o + 0u] = pos.x;
  out_verts[o + 1u] = pos.y;
  out_verts[o + 2u] = extrude.x;
  out_verts[o + 3u] = extrude.y;
  out_verts[o + 4u] = dist_along;
  out_verts[o + 5u] = side;
  out_verts[o + 6u] = fmeta.x;
  out_verts[o + 7u] = fmeta.y;
  out_verts[o + 8u] = fmeta.z;
  out_verts[o + 9u] = fmeta.w;
}

@compute @workgroup_size(64)
fn cs_line_extrude(@builtin(global_invocation_id) gid: vec3<u32>) {
  let seg_idx = gid.y * params.stride_x + gid.x;
  if (seg_idx >= params.segment_count) {
    return;
  }

  let seg = segments[seg_idx];
  let p0 = seg.v0.xy;
  let p1 = seg.v0.zw;
  let delta = p1 - p0;
  let seg_len = length(delta);

  let v_base = seg_idx * 4u;
  let i_base = seg_idx * 6u;
  let fmeta = vec4<f32>(seg.v1.z, seg.v1.w, seg.v2.x, seg.v2.y);

  if (seg_len <= 1e-5) {
    let z = vec2<f32>(0.0, 0.0);
    write_vertex(v_base + 0u, p0, z, seg.v1.x, -1.0, fmeta);
    write_vertex(v_base + 1u, p0, z, seg.v1.x, 1.0, fmeta);
    write_vertex(v_base + 2u, p0, z, seg.v1.y, -1.0, fmeta);
    write_vertex(v_base + 3u, p0, z, seg.v1.y, 1.0, fmeta);
    out_indices[i_base + 0u] = v_base;
    out_indices[i_base + 1u] = v_base;
    out_indices[i_base + 2u] = v_base;
    out_indices[i_base + 3u] = v_base;
    out_indices[i_base + 4u] = v_base;
    out_indices[i_base + 5u] = v_base;
    return;
  }

  let d_seg = delta / seg_len;
  let n_seg = left_normal(d_seg);
  let flags = u32(seg.v3.z + 0.5);
  let max_miter = seg.v3.w;

  var e0 = n_seg;
  if ((flags & SEG_FLAG_HAS_PREV) != 0u) {
    let prev_delta = p0 - seg.v2.zw;
    let prev_len = length(prev_delta);
    if (prev_len > 1e-5) {
      e0 = compute_join_extrude(prev_delta / prev_len, d_seg, n_seg, max_miter);
    }
  }

  var e1 = n_seg;
  if ((flags & SEG_FLAG_HAS_NEXT) != 0u) {
    let next_delta = seg.v3.xy - p1;
    let next_len = length(next_delta);
    if (next_len > 1e-5) {
      e1 = compute_join_extrude(d_seg, next_delta / next_len, n_seg, max_miter);
    }
  }

  write_vertex(v_base + 0u, p0, -e0, seg.v1.x, -1.0, fmeta);
  write_vertex(v_base + 1u, p0, e0, seg.v1.x, 1.0, fmeta);
  write_vertex(v_base + 2u, p1, -e1, seg.v1.y, -1.0, fmeta);
  write_vertex(v_base + 3u, p1, e1, seg.v1.y, 1.0, fmeta);

  out_indices[i_base + 0u] = v_base + 0u;
  out_indices[i_base + 1u] = v_base + 1u;
  out_indices[i_base + 2u] = v_base + 2u;
  out_indices[i_base + 3u] = v_base + 1u;
  out_indices[i_base + 4u] = v_base + 3u;
  out_indices[i_base + 5u] = v_base + 2u;
}
