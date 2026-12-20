// Full-Screen Post-Process Shaders (`coastal-shelf`, `parchment-grain`) — concatenated after `common.wgsl`.
// Zero vertex buffer: `vs_fullscreen` emits a 3-vertex full-screen triangle (`draw(3, 1, 0, 0)`).
// Native WebGPU top-down UV (v = 0 at top) — renders directly to swapchain with zero Y-flip pass.
// Bindings (@group(2)):
//   @binding(0) scene_color: resolved single-sample scene color texture
//   @binding(1) scene_aux:   resolved single-sample semantic aux texture
//   @binding(2) scene_samp:  linear clamp-to-edge sampler
// Entry points: `vs_fullscreen`, `fs_coastal_shelf`, `fs_parchment_grain`.

@group(2) @binding(0) var scene_color: texture_2d<f32>;
@group(2) @binding(1) var scene_aux: texture_2d<f32>;
@group(2) @binding(2) var scene_samp: sampler;

struct PostVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vi: u32) -> PostVsOut {
  var pos: vec2<f32>;
  var uv: vec2<f32>;
  switch (vi) {
    case 0u: {
      pos = vec2<f32>(-1.0, -1.0);
      uv = vec2<f32>(0.0, 1.0);
    }
    case 1u: {
      pos = vec2<f32>(3.0, -1.0);
      uv = vec2<f32>(2.0, 1.0);
    }
    default: {
      pos = vec2<f32>(-1.0, 3.0);
      uv = vec2<f32>(0.0, -1.0);
    }
  }
  var out: PostVsOut;
  out.clip_pos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = uv;
  return out;
}

fn hash12(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  p3 += vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

fn sample_land_ring_avg(uv: vec2<f32>, px: vec2<f32>, radius_px: f32, phase_rad: f32) -> f32 {
  var sum = 0.0;
  for (var i = 0; i < 8; i = i + 1) {
    let ang = phase_rad + f32(i) * 0.7853981634;
    let s = textureSampleLevel(scene_aux, scene_samp, uv + vec2<f32>(cos(ang), sin(ang)) * px * radius_px, 0.0);
    sum += s.g * s.a;
  }
  return sum * 0.125;
}

@fragment
fn fs_coastal_shelf(in: PostVsOut) -> @location(0) vec4<f32> {
  let scene = textureSampleLevel(scene_color, scene_samp, in.uv, 0.0);
  let aux = textureSampleLevel(scene_aux, scene_samp, in.uv, 0.0);
  var col = scene.rgb;

  // Gate bathymetric coastal shelf strictly on open ocean pixels (aux.a > 0.5 && aux.r > 0.5).
  if (aux.a > 0.5 && aux.r > 0.5) {
    let ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      let dpr = max(frame.pixel_ratio, 1.0);
      let fb_size = max(vec2<f32>(textureDimensions(scene_color, 0)), vec2<f32>(1.0));
      let px = vec2<f32>(1.0) / fb_size;

      let c1 = sample_land_ring_avg(in.uv, px, 2.2 * dpr, 0.0);
      let c2 = sample_land_ring_avg(in.uv, px, 6.0 * dpr, 0.3926990817);
      let c3 = sample_land_ring_avg(in.uv, px, 12.5 * dpr, 0.1963495408);

      let outer_band = smoothstep(0.02, 0.36, c3);
      let mid_band = smoothstep(0.03, 0.38, c2);
      let inner_band = smoothstep(0.04, 0.42, c1);
      let field = clamp(c1 * 0.52 + c2 * 0.32 + c3 * 0.16, 0.0, 1.0);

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

  // Gate sepia shoreline wash & ripple contours strictly on open ocean pixels (aux.a > 0.5 && aux.r > 0.5).
  if (aux.a > 0.5 && aux.r > 0.5) {
    let ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      let dpr = max(frame.pixel_ratio, 1.0);
      let px = vec2<f32>(1.0) / fb_size;

      let c1 = sample_land_ring_avg(in.uv, px, 2.2 * dpr, 0.0);
      let c2 = sample_land_ring_avg(in.uv, px, 6.0 * dpr, 0.3926990817);
      let c3 = sample_land_ring_avg(in.uv, px, 12.5 * dpr, 0.1963495408);

      let coast_field = clamp(c1 * 0.52 + c2 * 0.33 + c3 * 0.15, 0.0, 1.0);
      let shallows = vec3<f32>(0.898, 0.851, 0.733);
      let wave_ink = vec3<f32>(0.545, 0.455, 0.333);

      col = mix(col, shallows, smoothstep(0.02, 0.36, coast_field) * 0.48 * ocean_weight);
      let d1 = (coast_field - 0.26) / 0.055;
      let d2 = (coast_field - 0.11) / 0.042;
      let ripple = clamp(exp(-d1 * d1) * 0.62 + exp(-d2 * d2) * 0.44, 0.0, 1.0);
      col = mix(col, wave_ink, ripple * 0.34 * ocean_weight);
    }
  }

  // Apply subtle parchment paper grain & antique vignette inside drawn map sheet; keep outer desk matte clean.
  if (aux.a > 0.5) {
    let grain = (hash12(in.uv * fb_size) - 0.5) * frame.grain_strength;
    let centered = in.uv - vec2<f32>(0.5);
    let vig = 1.0 - dot(centered, centered) * frame.vignette_strength;
    col = clamp((col + vec3<f32>(grain)) * vig, vec3<f32>(0.0), vec3<f32>(1.0));
  }

  return vec4<f32>(col, 1.0);
}
