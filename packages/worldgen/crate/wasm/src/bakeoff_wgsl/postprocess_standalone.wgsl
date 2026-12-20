// Standalone Full-Screen Post-Process Shader (`coastal-shelf`, `parchment-grain`).
// Compiled directly WITHOUT `common.wgsl` — binds ONLY `@group(0)` Frame + `@group(1)` SceneTargets
// (no dummy empty bind group needed). Zero vertex buffer (`draw(3, 1, 0, 0)`).
// Uses precomputed 24-tap `const RING_DIRS` (zero runtime cos/sin).

struct FrameUniforms {
  viewport_size: vec2<f32>,
  zoom: f32,
  pixel_ratio: f32,
  sun_dir: vec2<f32>,
  px_per_meter: f32,
  time: f32,
  theme_mode: u32,
  _pad0: u32,
  grain_strength: f32,
  vignette_strength: f32,
  ocean_bg_color: vec4<f32>,
  ocean_color: vec4<f32>,
  lake_color: vec4<f32>,
  salt_lake_color: vec4<f32>,
  shallow_tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var scene_color: texture_2d<f32>;
@group(1) @binding(1) var scene_aux: texture_2d<f32>;
@group(1) @binding(2) var scene_samp: sampler;

struct PostVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

// Precomputed 24-tap unit directions for 3 concentric 8-tap rings (phases 0, pi/8, pi/16).
const RING_DIRS: array<vec2<f32>, 24> = array<vec2<f32>, 24>(
  vec2<f32>( 1.00000000,  0.00000000), vec2<f32>( 0.70710678,  0.70710678),
  vec2<f32>( 0.00000000,  1.00000000), vec2<f32>(-0.70710678,  0.70710678),
  vec2<f32>(-1.00000000,  0.00000000), vec2<f32>(-0.70710678, -0.70710678),
  vec2<f32>( 0.00000000, -1.00000000), vec2<f32>( 0.70710678, -0.70710678),
  vec2<f32>( 0.92387953,  0.38268343), vec2<f32>( 0.38268343,  0.92387953),
  vec2<f32>(-0.38268343,  0.92387953), vec2<f32>(-0.92387953,  0.38268343),
  vec2<f32>(-0.92387953, -0.38268343), vec2<f32>(-0.38268343, -0.92387953),
  vec2<f32>( 0.38268343, -0.92387953), vec2<f32>( 0.92387953, -0.38268343),
  vec2<f32>( 0.98078528,  0.19509032), vec2<f32>( 0.55557023,  0.83146961),
  vec2<f32>(-0.19509032,  0.98078528), vec2<f32>(-0.83146961,  0.55557023),
  vec2<f32>(-0.98078528, -0.19509032), vec2<f32>(-0.55557023, -0.83146961),
  vec2<f32>( 0.19509032, -0.98078528), vec2<f32>( 0.83146961, -0.55557023)
);

@vertex
fn vs_fullscreen(@builtin(vertex_index) vi: u32) -> PostVsOut {
  var pos: vec2<f32>;
  var uv: vec2<f32>;
  switch (vi) {
    case 0u: { pos = vec2<f32>(-1.0, -1.0); uv = vec2<f32>(0.0, 1.0); }
    case 1u: { pos = vec2<f32>(3.0, -1.0); uv = vec2<f32>(2.0, 1.0); }
    default: { pos = vec2<f32>(-1.0, 3.0); uv = vec2<f32>(0.0, -1.0); }
  }
  return PostVsOut(vec4<f32>(pos, 0.0, 1.0), uv);
}

fn hash12(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 += vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

fn land_tap(uv: vec2<f32>) -> f32 {
  let s = textureSampleLevel(scene_aux, scene_samp, uv, 0.0);
  return s.g * s.a;
}

fn sample_land_rings(uv: vec2<f32>, px: vec2<f32>, dpr: f32) -> vec3<f32> {
  let r1 = px * (2.2 * dpr);
  let r2 = px * (6.0 * dpr);
  let r3 = px * (12.5 * dpr);
  let c1 = (land_tap(uv + RING_DIRS[0] * r1) + land_tap(uv + RING_DIRS[1] * r1)
          + land_tap(uv + RING_DIRS[2] * r1) + land_tap(uv + RING_DIRS[3] * r1)
          + land_tap(uv + RING_DIRS[4] * r1) + land_tap(uv + RING_DIRS[5] * r1)
          + land_tap(uv + RING_DIRS[6] * r1) + land_tap(uv + RING_DIRS[7] * r1)) * 0.125;
  let c2 = (land_tap(uv + RING_DIRS[8] * r2) + land_tap(uv + RING_DIRS[9] * r2)
          + land_tap(uv + RING_DIRS[10] * r2) + land_tap(uv + RING_DIRS[11] * r2)
          + land_tap(uv + RING_DIRS[12] * r2) + land_tap(uv + RING_DIRS[13] * r2)
          + land_tap(uv + RING_DIRS[14] * r2) + land_tap(uv + RING_DIRS[15] * r2)) * 0.125;
  let c3 = (land_tap(uv + RING_DIRS[16] * r3) + land_tap(uv + RING_DIRS[17] * r3)
          + land_tap(uv + RING_DIRS[18] * r3) + land_tap(uv + RING_DIRS[19] * r3)
          + land_tap(uv + RING_DIRS[20] * r3) + land_tap(uv + RING_DIRS[21] * r3)
          + land_tap(uv + RING_DIRS[22] * r3) + land_tap(uv + RING_DIRS[23] * r3)) * 0.125;
  return vec3<f32>(c1, c2, c3);
}

@fragment
fn fs_coastal_shelf(in: PostVsOut) -> @location(0) vec4<f32> {
  let scene = textureSampleLevel(scene_color, scene_samp, in.uv, 0.0);
  let aux = textureSampleLevel(scene_aux, scene_samp, in.uv, 0.0);
  var col = scene.rgb;

  if (aux.a > 0.5 && aux.r > 0.5) {
    let ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      let dpr = max(frame.pixel_ratio, 1.0);
      let fb_size = max(vec2<f32>(textureDimensions(scene_color, 0)), vec2<f32>(1.0));
      let rings = sample_land_rings(in.uv, vec2<f32>(1.0) / fb_size, dpr);

      let outer_band = smoothstep(0.02, 0.36, rings.z);
      let mid_band = smoothstep(0.03, 0.38, rings.y);
      let inner_band = smoothstep(0.04, 0.42, rings.x);
      let field = clamp(rings.x * 0.52 + rings.y * 0.32 + rings.z * 0.16, 0.0, 1.0);

      let ocean_bg = frame.ocean_bg_color.rgb;
      let outer_col = mix(ocean_bg, vec3<f32>(0.46, 0.63, 0.82), 0.38);
      let mid_col = mix(ocean_bg, vec3<f32>(0.56, 0.73, 0.89), 0.58);
      let inner_col = mix(ocean_bg, vec3<f32>(0.70, 0.84, 0.95), 0.74);

      var shelf_col = col;
      shelf_col = mix(shelf_col, outer_col, outer_band * 0.65);
      shelf_col = mix(shelf_col, mid_col, mid_band * 0.68);
      shelf_col = mix(shelf_col, inner_col, inner_band * 0.58);
      shelf_col = mix(shelf_col, vec3<f32>(0.78, 0.90, 0.97), smoothstep(0.18, 0.55, field) * 0.25);

      col = mix(col, shelf_col, ocean_weight);
    }
  }

  return vec4<f32>(col, 1.0);
}

@fragment
fn fs_parchment_grain(in: PostVsOut) -> @location(0) vec4<f32> {
  let scene = textureSampleLevel(scene_color, scene_samp, in.uv, 0.0);
  let aux = textureSampleLevel(scene_aux, scene_samp, in.uv, 0.0);
  let fb_size = max(vec2<f32>(textureDimensions(scene_color, 0)), vec2<f32>(1.0));
  var col = scene.rgb;

  if (aux.a > 0.5 && aux.r > 0.5) {
    let ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      let dpr = max(frame.pixel_ratio, 1.0);
      let rings = sample_land_rings(in.uv, vec2<f32>(1.0) / fb_size, dpr);

      let coast_field = clamp(rings.x * 0.52 + rings.y * 0.33 + rings.z * 0.15, 0.0, 1.0);
      let shallows = vec3<f32>(0.898, 0.851, 0.733);
      let wave_ink = vec3<f32>(0.545, 0.455, 0.333);

      col = mix(col, shallows, smoothstep(0.02, 0.36, coast_field) * 0.48 * ocean_weight);
      let d1 = (coast_field - 0.26) / 0.055;
      let d2 = (coast_field - 0.11) / 0.042;
      let ripple = clamp(exp(-d1 * d1) * 0.62 + exp(-d2 * d2) * 0.44, 0.0, 1.0);
      col = mix(col, wave_ink, ripple * 0.34 * ocean_weight);
    }
  }

  if (aux.a > 0.5) {
    let grain = (hash12(in.uv * fb_size) - 0.5) * frame.grain_strength;
    let centered = in.uv - vec2<f32>(0.5);
    let vig = 1.0 - dot(centered, centered) * frame.vignette_strength;
    col = clamp((col + vec3<f32>(grain)) * vig, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  return vec4<f32>(col, 1.0);
}
