//! Modular GLSL 300 es evaluators for studio macro line overlay modes (`rail-services`,
//! `waterfalls`, `airships`, `teleportation`) concatenated before `LINE_PULL_FS`.

pub const GLSL_LINE_PULL_MODES: &str = r#"
const vec3 SERVICE_PALETTE[10] = vec3[10](
  vec3(0.85, 0.11, 0.11), vec3(0.96, 0.52, 0.04), vec3(0.85, 0.72, 0.00), vec3(0.13, 0.59, 0.20), vec3(0.62, 0.85, 0.10),
  vec3(0.89, 0.13, 0.62), vec3(0.58, 0.29, 0.84), vec3(0.08, 0.08, 0.08), vec3(0.99, 0.60, 0.72), vec3(0.00, 0.80, 0.80)
);

LineEval eval_rail_service(float svc_idx, float cat, float as_stripe, float abs_y, float s_oct, float line_half_w, float aa_y) {
  int k = int(mod(floor(svc_idx + 0.5), 10.0));
  vec3 pal = SERVICE_PALETTE[k];
  float core = 1.0 - smoothstep(0.62 - aa_y, 0.62 + aa_y, abs_y);
  float band_half_px = max(line_half_w, 0.5);
  float stripe_aa = 1.0 - smoothstep(0.84, 1.0, abs_y);
  vec3 rgb;
  if (cat > 9.5) {
    float wide = 1.0 - smoothstep(0.78 - aa_y, 0.78 + aa_y, abs_y);
    float rule = 1.0 - smoothstep(0.20 - aa_y, 0.20 + aa_y, abs_y);
    vec3 bands = mix(pal, vec3(0.98, 0.98, 0.96), rule);
    rgb = mix(vec3(0.98, 0.98, 0.96), bands, wide);
    float rule_in = mix(0.14, 0.22, smoothstep(1.1, 2.2, band_half_px));
    float rule_out = mix(0.26, 0.38, smoothstep(1.1, 2.2, band_half_px));
    float stripe_rule = 1.0 - smoothstep(rule_in, rule_out, abs_y);
    rgb = mix(rgb, mix(pal, vec3(0.98, 0.98, 0.96), stripe_rule), as_stripe);
  } else if (cat > 8.5) {
    float coupling = eval_octave_tick(s_oct, 30.0, 6.5, 0.55, 0.95);
    vec3 wagons = mix(pal, vec3(0.95, 0.93, 0.88), coupling);
    rgb = mix(vec3(0.17, 0.14, 0.11), wagons, core);
    vec3 wst = line_octave_state(s_oct, 16.0);
    float wp = frame.zoom >= 16.0 ? (7.0 * wst.y) : 7.0;
    float gap_half = wp * 0.14;
    float gap_s = eval_octave_tick(s_oct, 16.0, 7.0, max(gap_half - 0.4, 0.2), gap_half + 0.4);
    rgb = mix(rgb, mix(pal, vec3(0.17, 0.14, 0.11), gap_s), as_stripe);
  } else {
    rgb = mix(vec3(0.98, 0.98, 0.96), pal, core);
    rgb = mix(rgb, pal, as_stripe);
  }
  float edge_w_y = min(0.24, 0.55 / band_half_px);
  float edge_f_y = min(0.14, 0.30 / band_half_px);
  float band_edge = smoothstep(1.0 - edge_w_y - edge_f_y, 1.0 - edge_w_y * 0.25, abs_y);
  float edge_op = k == 7 ? 0.90 : mix(0.45, 0.85, smoothstep(1.1, 2.4, band_half_px));
  rgb = mix(rgb, vec3(0.98, 0.98, 0.96), band_edge * as_stripe * edge_op);
  float aa = mix(1.0 - smoothstep(0.86, 1.0, abs_y), stripe_aa, as_stripe);
  return LineEval(vec4(rgb, 0.95), aa);
}

float eval_waterfall_foam(float cat, float u_flow, float uv_y, float abs_y, float s_val, float aa_y) {
  float edge_noise = 0.05 * sin(s_val * 0.38 + uv_y * 5.0) + 0.03 * cos(s_val * 0.71 - uv_y * 3.0);
  float bank_mask = 1.0 - smoothstep(0.90 - aa_y + edge_noise, 1.0 + edge_noise, abs_y);
  if (bank_mask < 0.02) return 0.0;
  float bow = 0.050 * cos(uv_y * 2.8) + 0.020 * sin(uv_y * 9.0 + s_val * 0.14);
  float streaks = 0.5 + 0.5 * sin(uv_y * 13.0 + sin(s_val * 0.24) * 1.6) * cos(s_val * 0.34 - uv_y * 4.0);
  float ripples = 0.5 + 0.5 * sin(s_val * 0.62 + sin(uv_y * 7.0) * 1.3);
  float foam = 0.0;
  if (cat < 1.5) {
    float c1 = exp(-pow((u_flow - 0.24 - bow) / 0.085, 2.0));
    float c2 = exp(-pow((u_flow - 0.44 - bow * 0.8) / 0.075, 2.0)) * 0.88;
    float wake = smoothstep(0.12, 0.24, u_flow) * (1.0 - smoothstep(0.35, 0.98, u_flow));
    foam = clamp(max(c1, c2) + wake * (0.24 + 0.72 * streaks * ripples), 0.0, 1.0);
  } else if (cat < 2.5) {
    float c1 = exp(-pow((u_flow - 0.24 - bow * 0.7) / 0.058, 2.0));
    float pool = exp(-pow((u_flow - 0.46) / 0.24, 2.0)) * (0.20 + 0.68 * streaks * ripples);
    foam = clamp(c1 + pool * (1.0 - 0.22 * abs_y * abs_y), 0.0, 1.0);
  } else if (cat < 3.5) {
    float c1 = exp(-pow((u_flow - 0.24 - bow * 0.8) / 0.055, 2.0));
    float c2 = exp(-pow((u_flow - 0.46 - bow * 0.6) / 0.055, 2.0)) * 0.85;
    float c3 = exp(-pow((u_flow - 0.68 - bow * 0.5) / 0.055, 2.0)) * 0.72;
    float chute = smoothstep(0.16, 0.26, u_flow) * (1.0 - smoothstep(0.60, 0.98, u_flow));
    foam = clamp(max(c1, max(c2, c3)) * 0.96 + chute * (0.14 + 0.62 * streaks), 0.0, 1.0);
  } else {
    float env = smoothstep(0.06, 0.20, u_flow) * (1.0 - smoothstep(0.72, 0.98, u_flow));
    float chev = 0.5 + 0.5 * sin((u_flow * 26.0 - abs_y * 3.8) + sin(uv_y * 8.0) * 1.1);
    float rock = 0.5 + 0.5 * cos(s_val * 0.45 + uv_y * 9.5);
    foam = clamp(env * (0.14 + 0.78 * chev * (0.45 + 0.55 * rock) * (0.55 + 0.45 * streaks)), 0.0, 1.0);
  }
  return bank_mask * smoothstep(0.14, 0.68, foam) * 0.94;
}

LineEval eval_waterfall(float cat, float u_flow_raw, float uv_y, float abs_y, float s_oct, float aa_y, vec4 accent) {
  float u_flow = clamp(u_flow_raw, 0.0, 1.0);
  vec3 st = line_octave_state(s_oct, 13.0);
  float a0 = eval_waterfall_foam(cat, u_flow, uv_y, abs_y, st.x, aa_y);
  float a1 = st.z > 0.001 ? eval_waterfall_foam(cat, u_flow, uv_y, abs_y, st.x * 2.0, aa_y) : a0;
  vec3 foam_col = accent.a > 0.01 ? accent.rgb : vec3(0.95, 0.98, 1.0);
  return LineEval(vec4(foam_col, 1.0), mix(a0, a1, st.z));
}

vec3 eval_airship_oct(float s_local, float scale_local, float abs_y, float aa_y) {
  vec2 u = octave_offsets_px(s_local, scale_local, 24.0);
  float bar_dx = abs(u.x);
  float bar_core = (1.0 - smoothstep(5.75 - 0.42, 5.75 + 0.42, bar_dx)) * (1.0 - smoothstep(0.34 - aa_y, 0.34 + aa_y, abs_y));
  float bar_mask = (1.0 - smoothstep(6.35 - 0.42, 6.35 + 0.42, bar_dx)) * (1.0 - smoothstep(0.62 - aa_y, 0.62 + aa_y, abs_y));
  float manhattan = abs(u.y) / 3.4 + abs_y / 0.92;
  float dia_core = 1.0 - smoothstep(0.68 - 0.08, 0.68 + 0.08, manhattan);
  float dia_mask = 1.0 - smoothstep(1.0 - 0.08, 1.0 + 0.08, manhattan);
  return vec3(max(bar_mask, dia_mask), max(bar_core, dia_core), dia_core);
}

LineEval eval_airship(vec4 stroke_col, vec4 accent_col, float abs_y, float s_oct, float aa_y) {
  vec3 st = line_octave_state(s_oct, 30.0);
  vec3 r0 = eval_airship_oct(st.x, st.y, abs_y, aa_y);
  vec3 r1 = eval_airship_oct(st.x * 2.0, st.y * 0.5, abs_y, aa_y);
  vec3 r = mix(r0, r1, smoothstep(0.18, 0.88, st.z));
  vec3 casing = accent_col.a > 0.001 ? accent_col.rgb : vec3(0.97, 0.99, 1.0);
  vec3 dia_tint = mix(stroke_col.rgb, vec3(0.05, 0.52, 0.92), 0.25);
  vec3 core_col = mix(stroke_col.rgb, dia_tint, clamp(r.z, 0.0, 1.0));
  vec3 rgb = mix(casing, core_col, clamp(r.y, 0.0, 1.0));
  return LineEval(vec4(rgb, stroke_col.a), r.x);
}

vec3 eval_teleport_oct(float s_local, float scale_local, float abs_y, float aa_y) {
  vec2 u = octave_offsets_px(s_local, scale_local, 20.0);
  float bar_dx = abs(u.x);
  float bar_core = (1.0 - smoothstep(4.6 - 0.40, 4.6 + 0.40, bar_dx)) * (1.0 - smoothstep(0.32 - aa_y, 0.32 + aa_y, abs_y));
  float bar_mask = (1.0 - smoothstep(5.15 - 0.40, 5.15 + 0.40, bar_dx)) * (1.0 - smoothstep(0.58 - aa_y, 0.58 + aa_y, abs_y));
  float sigil_m = abs(u.y) / 2.7 + abs_y / 0.84;
  float sigil_core = 1.0 - smoothstep(0.64 - 0.08, 0.64 + 0.08, sigil_m);
  float sigil_mask = 1.0 - smoothstep(0.98 - 0.08, 0.98 + 0.08, sigil_m);
  return vec3(max(bar_mask, sigil_mask), max(bar_core, sigil_core), sigil_core);
}

LineEval eval_teleport(vec4 stroke_col, vec4 accent_col, float cat, float abs_y, float s_oct, float aa_y) {
  vec3 accent = accent_col.a > 0.001 ? accent_col.rgb : vec3(1.0, 0.96, 0.76);
  if (cat > 7.5) {
    float hub_mask = 1.0 - smoothstep(0.74 - aa_y, 0.74 + aa_y, abs_y);
    float hub_core = 1.0 - smoothstep(0.36 - aa_y, 0.36 + aa_y, abs_y);
    float rune_notch = eval_octave_tick(s_oct, 30.0, 9.0, 0.75, 1.45) * (1.0 - smoothstep(0.86 - aa_y, 0.96, abs_y));
    float sigil_mask = max(hub_mask, rune_notch);
    vec3 rgb = mix(accent, stroke_col.rgb, clamp(hub_core * (1.0 - rune_notch * 0.55), 0.0, 1.0));
    return LineEval(vec4(rgb, stroke_col.a), sigil_mask);
  }
  vec3 st = line_octave_state(s_oct, 30.0);
  vec3 r0 = eval_teleport_oct(st.x, st.y, abs_y, aa_y);
  vec3 r1 = eval_teleport_oct(st.x * 2.0, st.y * 0.5, abs_y, aa_y);
  vec3 r = mix(r0, r1, smoothstep(0.18, 0.88, st.z));
  float filament = (1.0 - smoothstep(0.24 - aa_y, 0.24 + aa_y, abs_y)) * 0.46;
  float tele_mask = max(filament, r.x);
  float core_w = clamp(max(filament * 0.85, r.y), 0.0, 1.0);
  vec3 rune_tint = mix(stroke_col.rgb, vec3(0.88, 0.14, 0.62), clamp(r.z, 0.0, 1.0) * 0.35);
  vec3 rgb = mix(accent, rune_tint, core_w);
  return LineEval(vec4(rgb, stroke_col.a), tele_mask * 0.88);
}

LineEval eval_cased_dash(
  vec3 casing_col, vec3 core_col, float casing_alpha, float core_alpha,
  float period_px, float core_len_px, float halo_pad_px,
  float core_half_ratio, bool continuous_casing,
  float abs_y, float s_oct, float line_half_w, float aa_y,
  bool pass_casing, bool pass_deck
) {
  float half_px = max(line_half_w, 0.75);
  float y_px = abs_y * half_px;
  float core_r = clamp(half_px * core_half_ratio, 0.62, max(half_px - 0.45, 0.72));
  float casing_r = half_px;

  vec3 st = line_octave_state(s_oct, 30.0);
  vec2 u = octave_offsets_px(st.x, st.y, period_px);
  float odd_t = smoothstep(0.28, 0.92, st.z);

  float core_half_seg = max(core_len_px * 0.5 - core_r, 0.0);
  float core0 = 1.0 - smoothstep(core_r - 0.35, core_r + 0.35, length(vec2(max(abs(u.x) - core_half_seg, 0.0), y_px)));

  float odd_len = mix(core_len_px * 0.35, core_len_px, odd_t);
  float odd_half_seg = max(odd_len * 0.5 - core_r, 0.0);
  float core1 = (1.0 - smoothstep(core_r - 0.35, core_r + 0.35, length(vec2(max(abs(u.y) - odd_half_seg, 0.0), y_px)))) * odd_t;
  float core_mask = max(core0, core1);

  float casing_mask;
  if (continuous_casing) {
    float band = 1.0 - smoothstep(0.92 - aa_y, 1.0, abs_y);
    casing_mask = band * mix(0.78, 1.0, core_mask);
  } else {
    float halo_half_seg = max(core_len_px * 0.5 + halo_pad_px - casing_r, 0.0);
    float halo0 = 1.0 - smoothstep(casing_r - 0.38, casing_r + 0.38, length(vec2(max(abs(u.x) - halo_half_seg, 0.0), y_px)));
    float odd_halo_pad = halo_pad_px * mix(0.55, 1.0, odd_t);
    float odd_halo_seg = max(odd_len * 0.5 + odd_halo_pad - casing_r, 0.0);
    float halo1 = (1.0 - smoothstep(casing_r - 0.38, casing_r + 0.38, length(vec2(max(abs(u.y) - odd_halo_seg, 0.0), y_px)))) * odd_t;
    casing_mask = max(halo0, halo1);
  }

  if (pass_casing) return LineEval(vec4(casing_col, casing_alpha), casing_mask);
  if (pass_deck) return LineEval(vec4(core_col, core_alpha), core_mask);
  float out_a = max(casing_alpha * casing_mask, core_alpha * core_mask);
  vec3 rgb = mix(casing_col, core_col, clamp(core_mask, 0.0, 1.0));
  return LineEval(vec4(rgb, out_a), out_a > 0.01 ? 1.0 : 0.0);
}
"#;
