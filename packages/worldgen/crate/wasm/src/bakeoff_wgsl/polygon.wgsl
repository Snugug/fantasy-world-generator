// Polygon Fill Shader (`map-ocean`, `landmass`, `polities`, `lakes`, etc.) — concatenated after `common.wgsl`.
// Vertex stride: 24 bytes (@location(0) pos: vec2<f32>, @location(1) fmeta: vec4<f32>).
// Pipeline overrides (default -1 = read tile uniforms for full backwards compatibility):
//   PALETTE_MODE: -1 uniform | 0 solid | 1 polity | 2 lake salinity | 3 biome | 4 province | 5 municipality | 6 seismic
//   AUX_MODE:     -1 uniform | 0 preserve | 1 ocean | 2 land | 3 lake salinity | 4 clear land

override PALETTE_MODE: i32 = -1;
override AUX_MODE: i32 = -1;

struct PolyVsIn {
  @location(0) pos: vec2<f32>,
  @location(1) fmeta: vec4<f32>,
};

struct PolyVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) @interpolate(flat) fmeta: vec4<f32>,
};

@vertex
fn vs_main(in: PolyVsIn) -> PolyVsOut {
  var out: PolyVsOut;
  out.fmeta = in.fmeta;
  out.clip_pos = tile.tile_matrix * vec4<f32>(in.pos, 0.0, 1.0);
  return out;
}

const POLITY_COLORS: array<vec3<f32>, 12> = array<vec3<f32>, 12>(
  vec3<f32>(0.8950, 0.6200, 0.5950),
  vec3<f32>(0.5850, 0.7100, 0.8750),
  vec3<f32>(0.6400, 0.7950, 0.6050),
  vec3<f32>(0.9050, 0.8050, 0.5650),
  vec3<f32>(0.7450, 0.6550, 0.8450),
  vec3<f32>(0.5650, 0.8000, 0.7650),
  vec3<f32>(0.9200, 0.7050, 0.5400),
  vec3<f32>(0.6250, 0.6650, 0.8750),
  vec3<f32>(0.7650, 0.8350, 0.5650),
  vec3<f32>(0.8850, 0.6300, 0.7200),
  vec3<f32>(0.5750, 0.7750, 0.8750),
  vec3<f32>(0.8650, 0.8100, 0.6150)
);
var<private> POLITY_LUT: array<vec3<f32>, 12> = POLITY_COLORS;

const SUBDIV_SHIFTS: array<vec3<f32>, 6> = array<vec3<f32>, 6>(
  vec3<f32>(0.0000, 0.0000, 0.0000),
  vec3<f32>(0.1400, 0.1100, 0.0400),
  vec3<f32>(-0.1500, -0.1200, -0.0500),
  vec3<f32>(0.0400, 0.1100, 0.1500),
  vec3<f32>(-0.0800, -0.1300, -0.1500),
  vec3<f32>(0.1600, 0.1600, 0.1200)
);
var<private> SUBDIV_LUT: array<vec3<f32>, 6> = SUBDIV_SHIFTS;

const BIOME_COLORS: array<vec3<f32>, 15> = array<vec3<f32>, 15>(
  vec3<f32>(0.285, 0.445, 0.645), // 0 ocean
  vec3<f32>(0.355, 0.535, 0.735), // 1 lake
  vec3<f32>(0.910, 0.945, 0.965), // 2 ice
  vec3<f32>(0.735, 0.755, 0.675), // 3 tundra
  vec3<f32>(0.335, 0.505, 0.395), // 4 boreal-forest
  vec3<f32>(0.265, 0.495, 0.385), // 5 temperate-rainforest
  vec3<f32>(0.455, 0.635, 0.420), // 6 temperate-deciduous-forest
  vec3<f32>(0.715, 0.795, 0.535), // 7 temperate-grassland
  vec3<f32>(0.765, 0.725, 0.505), // 8 mediterranean-scrub
  vec3<f32>(0.905, 0.835, 0.635), // 9 desert
  vec3<f32>(0.820, 0.765, 0.500), // 10 savanna
  vec3<f32>(0.365, 0.595, 0.365), // 11 tropical-seasonal-forest
  vec3<f32>(0.225, 0.475, 0.310), // 12 tropical-rainforest
  vec3<f32>(0.365, 0.575, 0.525), // 13 wetland
  vec3<f32>(0.725, 0.705, 0.678)  // 14 alpine
);
var<private> BIOME_LUT: array<vec3<f32>, 15> = BIOME_COLORS;

fn polity_color(raw_idx: f32) -> vec3<f32> {
  let idx = u32(clamp(i32(mod_f32(floor(raw_idx + 0.5), 12.0)), 0, 11));
  return POLITY_LUT[idx];
}

fn subdivision_color(polity_idx: f32, raw_tint_idx: f32, amp: f32) -> vec3<f32> {
  let base = polity_color(polity_idx);
  let t = u32(clamp(i32(mod_f32(max(0.0, floor(raw_tint_idx + 0.5)), 6.0)), 0, 5));
  return clamp(base + SUBDIV_LUT[t] * amp, vec3<f32>(0.04), vec3<f32>(0.98));
}

fn biome_color(raw_idx: f32) -> vec3<f32> {
  let b = u32(clamp(i32(floor(raw_idx + 0.5)), 0, 14));
  return BIOME_LUT[b];
}

fn seismic_color(raw_idx: f32) -> vec3<f32> {
  let band = i32(floor(raw_idx + 0.5));
  if (band <= 1) { return vec3<f32>(0.902, 0.659, 0.227); }
  if (band == 2) { return vec3<f32>(0.875, 0.357, 0.149); }
  return vec3<f32>(0.702, 0.106, 0.173);
}

@fragment
fn fs_main(in: PolyVsOut) -> MrtOut {
  let palette_mode = select(PALETTE_MODE, i32(floor(tile.params0.x + 0.5)), PALETTE_MODE < 0);
  var rgb = tile.color_a.rgb;

  switch (palette_mode) {
    case 1: {
      rgb = polity_color(in.fmeta.y);
    }
    case 2: {
      if (in.fmeta.y > 2.5) {
        let salt = select(frame.salt_lake_color, tile.color_b, tile.color_b.a > 0.01);
        if (salt.a > 0.01) {
          rgb = salt.rgb;
        }
      }
    }
    case 3: {
      rgb = biome_color(in.fmeta.y);
    }
    case 4: {
      rgb = subdivision_color(in.fmeta.y, in.fmeta.z, 1.0);
    }
    case 5: {
      rgb = subdivision_color(in.fmeta.y, in.fmeta.z, 0.75);
    }
    case 6: {
      rgb = seismic_color(in.fmeta.y);
    }
    default: {}
  }

  var out: MrtOut;
  out.color = vec4<f32>(rgb, tile.color_a.a * tile.tile_coord.w);

  let aux_mode = select(AUX_MODE, i32(floor(tile.params1.z + 0.5)), AUX_MODE < 0);
  switch (aux_mode) {
    case 1: {
      out.aux = vec4<f32>(1.0, 0.0, 0.0, 1.0);
    }
    case 2: {
      out.aux = vec4<f32>(0.0, 1.0, 0.0, 1.0);
    }
    case 3: {
      let salinity = select(0.5, 1.0, in.fmeta.y > 2.5);
      out.aux = vec4<f32>(0.0, 0.0, salinity, 1.0);
    }
    case 4: {
      out.aux = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    default: {
      out.aux = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
  }
  return out;
}
