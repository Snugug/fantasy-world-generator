//! GLSL 300 es full-fidelity 4-kind volcano relief (`10 × vec4`) and waterfall escarpment
//! (`5 × vec4` + 33-sample `base_profile`) evaluators spliced into `TERRAIN_RTT_FS`.

pub const TERRAIN_RTT_RELIEF_GLSL: &str = r#"
float wrap_angle_diff(float a, float b) {
  float d = a - b;
  d -= TWO_PI * floor((d + PI) / TWO_PI);
  return d;
}

vec2 unrotate_uv_cw(float su, float sv, uint rot_flags) {
  if ((rot_flags & 4u) != 0u) su = 1.0 - su;
  if ((rot_flags & 8u) != 0u) sv = 1.0 - sv;
  uint rot = rot_flags & 3u;
  if (rot == 0u) return vec2(su, sv);
  if (rot == 1u) return vec2(1.0 - sv, su);
  if (rot == 2u) return vec2(1.0 - su, 1.0 - sv);
  return vec2(sv, 1.0 - su);
}

float cinder_cone(float dx, float dy, float radius, float height) {
  float r = length(vec2(dx, dy));
  if (r >= radius || radius <= 1e-6) return 0.0;
  float cr = radius * 0.24;
  if (r > cr) {
    float u = (r - cr) / max(radius - cr, 1e-6);
    return height * pow(max(1.0 - u, 0.0), 1.65);
  }
  return height * (1.0 - 0.38 * (1.0 - smoothstep(0.25, 0.96, r / max(cr, 1e-6))));
}

float rift_arm(float rx, float ry, float r_base, float r_pit, float rim_h, float ang) {
  float ca = cos(ang); float sa = sin(ang);
  float along = rx * ca + ry * sa;
  float across = abs(-rx * sa + ry * ca);
  float s_a = r_pit * 1.15; float e_a = r_base * 0.88;
  float w_arm = r_base * 0.14;
  if (along <= s_a || along >= e_a || across >= w_arm * 2.6 || w_arm <= 1e-6) return 0.0;
  float u_a = (along - s_a) / max(e_a - s_a, 1e-6);
  float env = smoothstep(0.0, 0.16, u_a) * pow(max(1.0 - u_a, 0.0), 1.35);
  return rim_h * 0.14 * env * exp(-(across * across) / (w_arm * w_arm));
}

float eval_volcano(uint base, float cx, float cy) {
  vec4 v0 = fetch_relief(base);
  float dx = cx - v0.x; float dy = cy - v0.y;
  if (dx * dx + dy * dy >= v0.z * v0.z) return 0.0;
  vec4 v1 = fetch_relief(base + 1u);
  vec4 v2 = fetch_relief(base + 2u);
  vec4 v3 = fetch_relief(base + 3u);
  vec4 v4 = fetch_relief(base + 4u);
  vec4 v5 = fetch_relief(base + 5u);
  vec4 v6 = fetch_relief(base + 6u);
  vec4 v7 = fetch_relief(base + 7u);
  vec4 v8 = fetch_relief(base + 8u);
  vec4 v9 = fetch_relief(base + 9u);

  float rx = dx * v2.y + dy * v2.z;
  float ry = -dx * v2.z + dy * v2.y;
  int kind = int(v0.w + 0.5);
  float r_base = max(v1.x, 1e-6);
  float r_inner = max(v1.y, 1e-6);
  float rim_h = v1.z; float dep_d = v1.w;
  float inv_asp = 1.0 / max(v2.x, 1e-4);

  if (kind == 0) {
    float ey = ry * inv_asp;
    float raw_r = length(vec2(rx, ey));
    float theta = raw_r > 1e-6 ? atan(ey, rx) : 0.0;
    float r_eff = raw_r / (1.0 + 0.075 * cos(2.0 * theta + v2.w) + 0.045 * cos(3.0 * theta + v3.x));
    float h = 0.0;
    if (r_eff < r_base) {
      float rm_h = rim_h * (1.0 + 0.06 * cos(2.0 * theta + v3.x) + 0.04 * cos(3.0 * theta + v3.y));
      if (r_eff > r_inner) {
        float u = (r_eff - r_inner) / max(r_base - r_inner, 1e-6);
        float cone = rm_h * pow(max(1.0 - u, 0.0), 1.62);
        float g = v4.x * rm_h * sin(PI * u) * (1.0 - u) * (
          0.68 * sin(v3.z * theta + v3.w + 0.55 * u) +
          0.32 * cos((v3.z * 2.0 - 1.0) * theta - v3.w * 0.7 + 0.9 * u)
        );
        h = max(0.0, cone + g);
        if (v4.y > 0.5 && u < 0.52) {
          float da = wrap_angle_diff(theta, v4.z);
          h = max(0.0, h - dep_d * v4.w * exp(-(da * da) / 0.1764) * pow(max(1.0 - u / 0.52, 0.0), 1.5));
        }
      } else {
        float t = r_eff / r_inner;
        float floor_h = max(40.0, rim_h - dep_d);
        h = floor_h + (rm_h - floor_h) * smoothstep(0.28, 0.96, t);
        if (v4.y > 0.5) {
          float da = wrap_angle_diff(theta, v4.z);
          h -= dep_d * v4.w * exp(-(da * da) / 0.1764) * smoothstep(0.35, 0.95, t);
        }
        if (v5.x > 0.5 && t < 0.44) {
          float du = t / 0.44;
          h += v6.x * pow(max(1.0 - du * du, 0.0), 1.5);
        }
        h = max(40.0, h);
      }
    }
    if (v6.y >= 0.5) h += cinder_cone(rx - v6.z, ry - v6.w, v7.x, v7.y);
    if (v6.y >= 1.5) h += cinder_cone(rx - v7.z, ry - v7.w, v8.x, v8.y);
    return h;
  }
  if (kind == 1) {
    float ey = ry * inv_asp;
    float raw_r = length(vec2(rx, ey));
    float theta = raw_r > 1e-6 ? atan(ey, rx) : 0.0;
    float sc = 1.0 + 0.065 * cos(2.0 * theta + v2.w) + 0.055 * cos(3.0 * theta + v3.x) + 0.032 * cos(5.0 * theta + v3.y);
    float r_eff = raw_r / sc;
    if (r_eff >= r_base) return 0.0;
    float rm_h = rim_h * (1.0 + 0.11 * cos(2.0 * theta + v3.x) + 0.07 * cos(3.0 * theta + v3.y));
    float floor_h = max(90.0, rim_h - dep_d);
    if (r_eff > r_inner) {
      float u = (r_eff - r_inner) / max(r_base - r_inner, 1e-6);
      float g = v4.x * rm_h * sin(PI * u) * (1.0 - u) * sin(v3.z * theta + v3.w + 0.4 * u);
      return max(0.0, rm_h * pow(max(1.0 - u, 0.0), 1.42) + g);
    }
    float t = r_eff / r_inner;
    float wb = clamp(smoothstep(0.74, 0.98, t) + 0.08 * smoothstep(0.62, 0.76, t) * (1.0 - smoothstep(0.76, 0.92, t)), 0.0, 1.0);
    float h = floor_h + (rm_h - floor_h) * wb;
    if (v5.x > 0.5) h += cinder_cone(rx - v5.y, ry - v5.z, v5.w, v6.x) * (1.0 - smoothstep(0.78, 0.94, t));
    return h;
  }
  if (kind == 2) {
    float raw_r = length(vec2(rx, ry));
    if (raw_r >= r_base * 1.06) return 0.0;
    float pit_r = length(vec2(rx, ry * inv_asp));
    float h = 0.0;
    if (pit_r > r_inner) {
      float u = clamp((raw_r - r_inner * v2.x) / max(1e-6, r_base - r_inner * v2.x), 0.0, 1.0);
      h = rim_h * pow(max(1.0 - u * u, 0.0), 1.45);
    } else {
      float t = pit_r / r_inner;
      float wf = 0.56 * smoothstep(0.76, 0.98, t) + 0.44 * smoothstep(0.42, 0.64, t);
      h = rim_h - dep_d * (1.0 - wf);
      float pd = length(vec2(rx - v5.y, ry - v5.z));
      if (pd < v5.w && v5.w > 1e-6) h -= v6.x * (1.0 - smoothstep(0.55, 0.98, pd / v5.w));
      h = max(60.0, h);
    }
    h += rift_arm(rx, ry, r_base, r_inner, rim_h, 0.0);
    h += rift_arm(rx, ry, r_base, r_inner, rim_h, v8.w);
    if (v8.z >= 2.5) h += rift_arm(rx, ry, r_base, r_inner, rim_h, v9.x);
    if (v6.y >= 0.5) {
      float d1 = length(vec2(rx - v6.z, ry - v6.w));
      if (d1 < v7.x && v7.x > 1e-6) {
        float t1 = d1 / v7.x;
        h = max(40.0, h + exp(-pow((t1 - 0.82) / 0.18, 2.0)) * v7.y * 0.35 - v7.y * (1.0 - smoothstep(0.45, 0.85, t1)));
      }
    }
    if (v6.y >= 1.5) {
      float d2 = length(vec2(rx - v7.z, ry - v7.w));
      if (d2 < v8.x && v8.x > 1e-6) {
        float t2 = d2 / v8.x;
        h = max(40.0, h + exp(-pow((t2 - 0.82) / 0.18, 2.0)) * v8.y * 0.35 - v8.y * (1.0 - smoothstep(0.45, 0.85, t2)));
      }
    }
    return h;
  }
  float abs_along = abs(rx);
  if (abs_along >= r_base) return 0.0;
  float u_l = abs_along / r_base;
  float env_l = pow(max(1.0 - u_l * u_l, 0.0), 1.45);
  float abs_across = abs(ry - v9.y * sin((PI * rx) / r_base));
  float half_apron = r_base * v2.x;
  if (abs_across >= half_apron) return 0.0;
  float prof = abs_across > r_inner
    ? (rim_h * pow(max(1.0 - (abs_across - r_inner) / max(half_apron - r_inner, 1e-6), 0.0), 1.48)
       + rim_h * 0.14 * exp(-pow(((abs_across - r_inner) / max(half_apron - r_inner, 1e-6)) / 0.14, 2.0)))
    : (rim_h * 1.14 - dep_d * (1.0 - smoothstep(0.42, 0.96, abs_across / r_inner)));
  float h = max(0.0, prof * env_l);
  int vcnt = min(int(v9.z + 0.5), 16);
  float vr = r_inner * 1.08;
  for (int vi = 0; vi < 16; vi++) {
    if (vi >= vcnt) break;
    float frac = vcnt > 1 ? (-0.58 + 1.16 * float(vi) / float(vcnt - 1)) : 0.0;
    float vd = length(vec2(rx - frac * r_base, ry - v9.y * sin(PI * frac)));
    if (vd < vr && vr > 1e-6) {
      float vt = vd / vr;
      h = max(30.0, h + (exp(-pow((vt - 0.68) / 0.24, 2.0)) * rim_h * 0.24 - dep_d * 0.42 * (1.0 - smoothstep(0.32, 0.68, vt))) * env_l);
    }
  }
  return h;
}

float fetch_profile_at(uint base_v4, int k) {
  vec4 v = fetch_relief(base_v4 + uint(k >> 2));
  int lane = k & 3;
  if (lane == 0) return v.x;
  if (lane == 1) return v.y;
  if (lane == 2) return v.z;
  return v.w;
}

float eval_escarpment(uint eid, vec2 tile_ori, vec2 pos_off) {
  uint hb = rtt.grid_bases2.z + eid * 5u;
  vec4 e0 = fetch_relief(hb);
  vec4 e1 = fetch_relief(hb + 1u);
  vec4 e2 = fetch_relief(hb + 2u);
  vec4 e3 = fetch_relief(hb + 3u);
  vec4 e4 = fetch_relief(hb + 4u);

  float dx = ((tile_ori.x - e0.x) + pos_off.x) * e0.z;
  float dy = ((tile_ori.y - e0.y) + pos_off.y) * e0.w;
  float s = dx * e1.x + dy * e1.y;
  if (s <= -e2.x || s >= e2.y) return 0.0;
  float abs_t = abs(dx * e1.z + dy * e1.w);
  if (abs_t >= e2.w) return 0.0;

  float u = (s + e2.x) / max(e2.z, 1e-4);
  float u2 = u * u; float u4 = u2 * u2; float u12 = u4 * u4 * u4;
  float m = 1.0 - u; float m2 = m * m; float m4 = m2 * m2; float m12 = m4 * m4 * m4;
  float lat_norm = abs_t / max(e2.w, 1e-4);
  float lat_fade = 1.0 - smoothstep(0.0, 1.0, lat_norm);
  float u_start = (e3.y * lat_norm * lat_norm) / max(e2.z, 1e-4);
  float step_t = smoothstep(0.0, 1.0, (u - u_start) / max(e3.x, 1e-4));
  float mid_t = smoothstep(0.0, 1.0, u);
  float h_target = e3.z - e4.x * u - e4.y * (1.0 - m12) - e4.z * u12 - e4.w * mid_t - e3.w * step_t;

  float u_idx = clamp(u * 32.0, 0.0, 32.0);
  int k = min(int(floor(u_idx)), 31);
  float frac = u_idx - float(k);
  uint pb = rtt.grid_bases2.w + eid * 9u;
  float incision = h_target - mix(fetch_profile_at(pb, k), fetch_profile_at(pb, k + 1), frac);
  return incision < 0.0 ? incision * lat_fade : 0.0;
}
"#;
