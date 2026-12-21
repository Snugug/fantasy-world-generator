//! GLSL 300 es RTC polygon shader (`POLYGON_VS`, `POLYGON_FS`) covering all 11 studio polygon
//! palette modes: solid, polities, lakes (salinity), biomes, provinces/municipalities, seismic
//! zones, religions/languages/cultures (16×4-bit proportional diagonal hatching), and rural land use.

pub const POLYGON_VS: &str = r#"
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
flat out vec4 v_fmeta;

void main() {
  v_fmeta = a_meta;
  gl_Position = tile.tile_matrix * vec4(a_pos, 0.0, 1.0);
}
"#;

pub const POLYGON_FS: &str = r#"
flat in vec4 v_fmeta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

const vec3 POLITY_COLORS[12] = vec3[12](
  vec3(0.8950, 0.6200, 0.5950), vec3(0.5850, 0.7100, 0.8750), vec3(0.6400, 0.7950, 0.6050),
  vec3(0.9050, 0.8050, 0.5650), vec3(0.7450, 0.6550, 0.8450), vec3(0.5650, 0.8000, 0.7650),
  vec3(0.9200, 0.7050, 0.5400), vec3(0.6250, 0.6650, 0.8750), vec3(0.7650, 0.8350, 0.5650),
  vec3(0.8850, 0.6300, 0.7200), vec3(0.5750, 0.7750, 0.8750), vec3(0.8650, 0.8100, 0.6150)
);

const vec3 SUBDIV_SHIFTS[6] = vec3[6](
  vec3(0.0000, 0.0000, 0.0000), vec3(0.1400, 0.1100, 0.0400), vec3(-0.1500, -0.1200, -0.0500),
  vec3(0.0400, 0.1100, 0.1500), vec3(-0.0800, -0.1300, -0.1500), vec3(0.1600, 0.1600, 0.1200)
);

const vec3 BIOME_COLORS[15] = vec3[15](
  vec3(0.285, 0.445, 0.645), vec3(0.355, 0.535, 0.735), vec3(0.910, 0.945, 0.965),
  vec3(0.735, 0.755, 0.675), vec3(0.335, 0.505, 0.395), vec3(0.265, 0.495, 0.385),
  vec3(0.455, 0.635, 0.420), vec3(0.715, 0.795, 0.535), vec3(0.765, 0.725, 0.505),
  vec3(0.905, 0.835, 0.635), vec3(0.820, 0.765, 0.500), vec3(0.365, 0.595, 0.365),
  vec3(0.225, 0.475, 0.310), vec3(0.365, 0.575, 0.525), vec3(0.725, 0.705, 0.678)
);

const vec3 RELIGION_COLORS[16] = vec3[16](
  vec3(0.7843, 0.3529, 0.2902), vec3(0.2431, 0.4902, 0.6902), vec3(0.3059, 0.6039, 0.3843), vec3(0.8235, 0.5804, 0.2000),
  vec3(0.5059, 0.3608, 0.7608), vec3(0.1725, 0.6235, 0.5804), vec3(0.7686, 0.3490, 0.5529), vec3(0.4902, 0.6118, 0.2667),
  vec3(0.7216, 0.4275, 0.2314), vec3(0.3059, 0.4039, 0.7216), vec3(0.6471, 0.2824, 0.3569), vec3(0.2902, 0.5490, 0.4784),
  vec3(0.7608, 0.6431, 0.2275), vec3(0.4157, 0.3333, 0.6588), vec3(0.3647, 0.5294, 0.6588), vec3(0.5608, 0.4196, 0.3294)
);

const vec3 LANGUAGE_COLORS[16] = vec3[16](
  vec3(0.2314, 0.4941, 0.6314), vec3(0.7882, 0.4078, 0.2745), vec3(0.3059, 0.5765, 0.4078), vec3(0.7255, 0.5451, 0.1843),
  vec3(0.4824, 0.3647, 0.7216), vec3(0.1765, 0.5882, 0.6000), vec3(0.7216, 0.3333, 0.4980), vec3(0.4314, 0.5608, 0.2392),
  vec3(0.6196, 0.4196, 0.2627), vec3(0.3098, 0.3843, 0.7098), vec3(0.7608, 0.3373, 0.3373), vec3(0.2392, 0.5216, 0.4471),
  vec3(0.7686, 0.6039, 0.2706), vec3(0.5490, 0.3529, 0.6118), vec3(0.3333, 0.4902, 0.6196), vec3(0.4902, 0.4784, 0.2784)
);

const vec3 CULTURE_COLORS[16] = vec3[16](
  vec3(0.7882, 0.3569, 0.3059), vec3(0.2471, 0.5098, 0.6588), vec3(0.3059, 0.6078, 0.4078), vec3(0.8118, 0.5529, 0.2039),
  vec3(0.5020, 0.3686, 0.7686), vec3(0.7451, 0.3765, 0.5686), vec3(0.1804, 0.6314, 0.5961), vec3(0.5608, 0.4353, 0.3686),
  vec3(0.3647, 0.4314, 0.7608), vec3(0.5333, 0.6902, 0.2941), vec3(0.8314, 0.4157, 0.5176), vec3(0.2902, 0.5490, 0.4824),
  vec3(0.7098, 0.5725, 0.2431), vec3(0.4157, 0.4980, 0.7216), vec3(0.6510, 0.3686, 0.2745), vec3(0.2431, 0.6118, 0.7098)
);

const vec3 LAND_USE_COLORS[8] = vec3[8](
  vec3(0.8510, 0.7220, 0.3570), vec3(0.3020, 0.6390, 0.5450),
  vec3(0.7690, 0.5730, 0.2940), vec3(0.4270, 0.7100, 0.3760),
  vec3(0.7020, 0.3610, 0.4550), vec3(0.6200, 0.7610, 0.4550),
  vec3(0.2390, 0.4590, 0.3220), vec3(0.5410, 0.4750, 0.4390)
);

vec3 share_palette_color(int slot, int palette_mode) {
  int idx = clamp(slot, 0, 15);
  if (palette_mode == 9) return CULTURE_COLORS[idx];
  if (palette_mode == 8) return LANGUAGE_COLORS[idx];
  return RELIGION_COLORS[idx];
}

vec3 eval_share_hatch(vec4 fmeta, int palette_mode, vec3 fallback) {
  uint m0 = uint(round(max(0.0, fmeta.y)));
  uint m1 = uint(round(max(0.0, fmeta.z)));
  uint m2 = uint(round(max(0.0, fmeta.w)));

  int active_idx[16];
  float active_w[16];
  int count = 0;
  float total_w = 0.0;

  for (int i = 0; i < 16; i++) {
    uint nibble = i < 5
      ? ((m0 >> uint(i * 4)) & 15u)
      : (i < 10 ? ((m1 >> uint((i - 5) * 4)) & 15u) : ((m2 >> uint((i - 10) * 4)) & 15u));
    if (nibble > 0u) {
      active_idx[count] = i;
      active_w[count] = float(nibble);
      total_w += float(nibble);
      count++;
    }
  }
  if (count == 0) return fallback;
  if (count == 1) return share_palette_color(active_idx[0], palette_mode);

  float period = (6.0 + 3.5 * float(count)) * max(frame.pixel_ratio, 1.0);
  float band = fract((gl_FragCoord.x + gl_FragCoord.y) / period);
  float aa = 1.15 / period;

  vec3 col = share_palette_color(active_idx[count - 1], palette_mode);
  float acc = 0.0;
  for (int k = 0; k < 16; k++) {
    if (k >= count) break;
    vec3 ck = share_palette_color(active_idx[k], palette_mode);
    float edge = k == 0 ? smoothstep(0.0, aa, band) : smoothstep(acc - aa, acc + aa, band);
    col = mix(col, ck, edge);
    acc += active_w[k] / total_w;
  }
  return col;
}

void main() {
  int palette_mode = int(floor(tile.params0.x + 0.5));
  vec3 rgb = tile.color_a.rgb;

  if (palette_mode == 1) {
    rgb = POLITY_COLORS[int(mod(floor(v_fmeta.y + 0.5), 12.0))];
  } else if (palette_mode == 2) {
    if (v_fmeta.y > 2.5) {
      vec4 salt = tile.color_b.a > 0.01 ? tile.color_b : frame.salt_lake_color;
      if (salt.a > 0.01) rgb = salt.rgb;
    }
  } else if (palette_mode == 3) {
    rgb = BIOME_COLORS[clamp(int(floor(v_fmeta.y + 0.5)), 0, 14)];
  } else if (palette_mode == 4 || palette_mode == 5) {
    vec3 base = POLITY_COLORS[int(mod(floor(v_fmeta.y + 0.5), 12.0))];
    vec3 shift = SUBDIV_SHIFTS[int(mod(max(0.0, floor(v_fmeta.z + 0.5)), 6.0))];
    rgb = clamp(base + shift * (palette_mode == 4 ? 1.0 : 0.75), vec3(0.04), vec3(0.98));
  } else if (palette_mode == 6) {
    int band = int(floor(v_fmeta.y + 0.5));
    rgb = band <= 1 ? vec3(0.902, 0.659, 0.227) : (band == 2 ? vec3(0.875, 0.357, 0.149) : vec3(0.702, 0.106, 0.173));
  } else if (palette_mode >= 7 && palette_mode <= 9) {
    rgb = eval_share_hatch(v_fmeta, palette_mode, tile.color_a.rgb);
  } else if (palette_mode == 10) {
    rgb = LAND_USE_COLORS[clamp(int(floor(v_fmeta.y + 0.5)) - 1, 0, 7)];
  }

  outColor = vec4(rgb, tile.color_a.a * tile.tile_coord.w);
  int aux_mode = int(floor(tile.params1.z + 0.5));
  if (aux_mode == 1) outAux = vec4(1.0, 0.0, 0.0, 1.0);
  else if (aux_mode == 2) outAux = vec4(0.0, 1.0, 0.0, 1.0);
  else if (aux_mode == 3) outAux = vec4(0.0, 0.0, v_fmeta.y > 2.5 ? 1.0 : 0.5, 1.0);
  else if (aux_mode == 4) outAux = vec4(0.0, 0.0, 0.0, 1.0);
  else outAux = vec4(0.0);
}
"#;
