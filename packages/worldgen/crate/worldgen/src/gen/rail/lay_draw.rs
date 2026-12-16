//! Port of packages/generator/src/rail/lay-draw.ts.
//!
//! Draws a laid stretch as a smooth line.

use std::f64::consts::PI;

use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::rail::lay_draw_curve::{bezier_by_angle, tightest_radius, Curve};
use crate::gen::rail::lay_layers::JunctionEnds;
use crate::gen::rail::lay_rules::{
    turn_at, Cand, Chord, LaidStretch, LayRules, MAX_RADIUS_METERS, MIN_RADIUS_METERS, PLATFORM_METERS,
};
use crate::gen::terrain_ground::{ground_sampler, TerrainGround};
use crate::gen::voronoi_geom::find_nearest_cell;


#[inline]
fn lerp(a: &Cand, b: &Cand, t: f64) -> [f64; 2] {
    [a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t]
}

/// `drawLaid`: the drawn line: the laid points with each bend rounded on a curve no tighter than the
/// minimum radius, kept inside the two cells either side of the bend, clear of tunnel portals, and no
/// higher or steeper on the ground than the corner it replaces.
#[allow(clippy::too_many_arguments)]
pub fn draw_laid(
    state: &WorldState,
    tg: &TerrainGround,
    rules: &LayRules,
    pts: &[Cand],
    chords: &[Chord],
    tunnel_on: &[bool],
    cell_of: &[u32],
    holds: bool,
    throat_start: bool,
    throat_end: bool,
    junction_ends: &JunctionEnds,
) -> LaidStretch {
    let mesh = &state.mesh;
    let r = state.meta.planet_radius_meters;
    let mut out: Vec<f64> = Vec::with_capacity(pts.len() * 8);
    let mut spans: Vec<[u32; 2]> = Vec::new();
    let mut open_tunnel: i64 = -1;
    // Points closer than this to the one before are dropped (stored as float32, they would make false corners), degrees.
    let min_step_deg = 5.0 / ((PI / 180.0) * r);
    let push = |out: &mut Vec<f64>, lon: f64, lat: f64, keep: bool| {
        let x = lon as f32 as f64;
        let y = lat as f32 as f64;
        let n = out.len();
        if n >= 2 {
            let dx = (x - out[n - 2]) * libm::cos((y * PI) / 180.0);
            let dy = y - out[n - 1];
            if (dx * dx + dy * dy).sqrt() < min_step_deg {
                // The station's own point is kept exactly; the one just before it gives way.
                if keep && n >= 4 {
                    out[n - 2] = x;
                    out[n - 1] = y;
                }
                return;
            }
        }
        out.push(x);
        out.push(y);
    };
    push(&mut out, pts[0].lon, pts[0].lat, false);
    // The bend at each point (0 at the ends).
    let bend: Vec<f64> = (0..pts.len()).map(|k| if k == 0 || k == pts.len() - 1 { 0.0 } else { turn_at(&pts[k - 1], &pts[k], &pts[k + 1]) }).collect();
    let last_chord = chords.len() as i64 - 1;
    // Most of chord i a curve may take at either end (a station throat keeps its platform end straight).
    let cap = |i: usize| -> f64 {
        let ii = i as i64;
        if (i == 0 && throat_start && junction_ends.start) || (ii == last_chord && throat_end && junction_ends.end) {
            1.0
        } else if (i == 0 && throat_start) || (ii == last_chord && throat_end) {
            1.0 - f64::min(PLATFORM_METERS / chords[i].length_meters, 1.0 / 3.0)
        } else {
            0.95
        }
    };
    // Share of chord i the bend at its far end (point i + 1) may take.
    let end_share = |i: usize| -> f64 {
        let a = bend[i];
        let b = bend[i + 1];
        if a + b > 0.0 {
            f64::min(cap(i), b / (a + b))
        } else {
            0.0
        }
    };
    // Share of chord i the bend at its near end (point i) may take.
    let start_share = |i: usize| -> f64 {
        let a = bend[i];
        let b = bend[i + 1];
        if a + b > 0.0 {
            f64::min(cap(i), a / (a + b))
        } else {
            0.0
        }
    };
    // Where each chord's drawn part starts (after the previous bend's curve), as a fraction of the chord.
    let mut start_frac = 0.0;
    let mut curve_buf: Vec<[f64; 2]> = Vec::new();
    let mut sampler = ground_sampler(tg, state);
    let mut i = 0usize;
    while i + 1 < pts.len() {
        let a = &pts[i];
        let b = &pts[i + 1];
        let ch = &chords[i];
        // The bend at b (if any) shortens this chord's end.
        let mut end_frac = 1.0;
        let mut arc: Vec<[f64; 2]> = Vec::new();
        let mut next_start = 0.0;
        if i + 2 < pts.len() {
            let c = &pts[i + 2];
            let theta = turn_at(a, b, c);
            if theta > (0.5 * PI) / 180.0 {
                let next = &chords[i + 1];
                let half = theta / 2.0;
                let tan_half = libm::sin(half) / libm::cos(half);
                // Room for the curve on either chord.
                let mut room_a = end_share(i) * ch.length_meters;
                let mut room_b = start_share(i + 1) * next.length_meters;
                if tunnel_on[i] {
                    room_a = f64::min(room_a, (1.0 - ch.tunnel_to) * ch.length_meters * 0.9);
                }
                if tunnel_on[i + 1] {
                    room_b = f64::min(room_b, next.tunnel_from * next.length_meters * 0.9);
                }
                let mut t_a = f64::min(room_a, MAX_RADIUS_METERS * tan_half);
                let mut t_b = f64::min(room_b, MAX_RADIUS_METERS * tan_half);
                // The curve from tA before b to tB after it: a quadratic Bézier tangent to both chords, split by angle.
                let curve_for = |ta0: f64, tb0: f64| -> Curve {
                    // A lopsided curve is tight at its short end: the arms differ by at most 3 to 1.
                    let ta = f64::min(ta0, 3.0 * tb0);
                    let tb = f64::min(tb0, 3.0 * ta0);
                    let fa = 1.0 - ta / ch.length_meters;
                    let fb = tb / next.length_meters;
                    Curve { fa, fb, pts: bezier_by_angle(lerp(a, b, fa), [b.lon, b.lat], lerp(b, c, fb)) }
                };
                let mut chosen: Option<Curve> = None;
                // Broadest first; inside the two cells either side of the bend, then allowed to clip a neighbouring cell's corner.
                let t_a0 = t_a;
                let t_b0 = t_b;
                // A junction's throat runs beside the track it leaves, out of its own cell.
                let off_junction = (i == 0 && throat_start && junction_ends.start) || ((i + 1) as i64 == last_chord && throat_end && junction_ends.end);
                let mut tries = if off_junction { 5 } else { 0 };
                while tries < 10 && f64::min(t_a, t_b) / tan_half >= MIN_RADIUS_METERS {
                    'body: {
                        if tries == 5 {
                            t_a = t_a0;
                            t_b = t_b0;
                        }
                        let strict = tries < 5;
                        let cand = curve_for(t_a, t_b);
                        // Inside the two cells either side of the bend.
                        if strict {
                            let mut inside = true;
                            for &[lon, lat] in &cand.pts {
                                let cell = find_nearest_cell(mesh, lon, lat, cell_of[i + 1] as f64) as u32;
                                if cell != cell_of[i] && cell != cell_of[i + 1] {
                                    inside = false;
                                    break;
                                }
                            }
                            if !inside {
                                break 'body;
                            }
                        }
                        let p0 = lerp(a, b, cand.fa);
                        let p2 = lerp(b, c, cand.fb);
                        curve_buf.clear();
                        curve_buf.push(p0);
                        curve_buf.extend_from_slice(&cand.pts);
                        curve_buf.push(p2);
                        if tightest_radius(r, &curve_buf) < MIN_RADIUS_METERS {
                            break 'body;
                        }
                        // The curve keeps to the ground of the corner it cuts.
                        let mut corner_hi = f64::NEG_INFINITY;
                        for [x0, y0, x1, y1] in [[p0[0], p0[1], b.lon, b.lat], [b.lon, b.lat, p2[0], p2[1]]] {
                            for s in 0..=4 {
                                let s = s as f64;
                                corner_hi = f64::max(corner_hi, sampler.sample(x0 + ((x1 - x0) * s) / 4.0, y0 + ((y1 - y0) * s) / 4.0));
                            }
                        }
                        let mut ok = true;
                        let mut h_prev = f64::max(0.0, sampler.sample(p0[0], p0[1]));
                        let mut run = 0.0;
                        let mut k = 1;
                        while k < curve_buf.len() && ok {
                            let h = f64::max(0.0, sampler.sample(curve_buf[k][0], curve_buf[k][1]));
                            if h > corner_hi + rules.earthworks_meters {
                                ok = false;
                            }
                            run += haversine_meters(curve_buf[k - 1][0], curve_buf[k - 1][1], curve_buf[k][0], curve_buf[k][1], r);
                            if run >= 2000.0 {
                                if ((h - h_prev).abs() - 2.0 * rules.earthworks_meters) / run > rules.ruling_gradient {
                                    ok = false;
                                }
                                h_prev = h;
                                run = 0.0;
                            }
                            k += 1;
                        }
                        if !ok {
                            break 'body;
                        }
                        chosen = Some(cand);
                    }
                    if chosen.is_some() {
                        break;
                    }
                    tries += 1;
                    t_a /= 2.0;
                    t_b /= 2.0;
                }
                // A bend is never left as a corner: the track takes the tightest curve a line may, or as much as the chords allow.
                let chosen = chosen.unwrap_or_else(|| {
                    // Symmetric, so its tightest point is the arc's own radius.
                    let t = f64::max(1.0, [room_a, room_b, 2.0 * MIN_RADIUS_METERS * tan_half].iter().copied().fold(f64::INFINITY, f64::min));
                    curve_for(t, t)
                });
                end_frac = chosen.fa;
                arc = chosen.pts;
                next_start = chosen.fb;
            }
        }
        // The chord's own part, with its tunnel portals.
        if tunnel_on[i] && ch.tunnel_to > ch.tunnel_from {
            let f0 = f64::max(start_frac, ch.tunnel_from);
            let f1 = f64::min(end_frac, ch.tunnel_to);
            if f1 > f0 {
                let p0 = lerp(a, b, f0);
                push(&mut out, p0[0], p0[1], false);
                let i0 = (out.len() / 2 - 1) as u32;
                let p1 = lerp(a, b, f1);
                push(&mut out, p1[0], p1[1], false);
                let i1 = (out.len() / 2 - 1) as u32;
                // A tunnel that runs on from the one before (back to back) is one tunnel.
                if open_tunnel >= 0 && !spans.is_empty() && spans[spans.len() - 1][1] == i0 {
                    let l = spans.len() - 1;
                    spans[l][1] = i1;
                } else if i1 > i0 {
                    spans.push([i0, i1]);
                }
                open_tunnel = if ch.tunnel_to >= 0.999 { i1 as i64 } else { -1 };
            }
        } else {
            open_tunnel = -1;
        }
        if i + 1 == pts.len() - 1 {
            push(&mut out, b.lon, b.lat, true);
        } else if end_frac < 1.0 {
            let p = lerp(a, b, end_frac);
            push(&mut out, p[0], p[1], false);
            for q in &arc {
                push(&mut out, q[0], q[1], false);
            }
            let c = &pts[i + 2];
            let p2 = lerp(b, c, next_start);
            push(&mut out, p2[0], p2[1], false);
        } else {
            push(&mut out, b.lon, b.lat, false);
        }
        start_frac = next_start;
        i += 1;
    }
    // The ends are the stations exactly.
    LaidStretch { coords: fmg_js::jsb::Float32Array::from(out.iter().map(|&v| v as f32).collect::<Vec<f32>>()), tunnel_spans: spans, holds }
}
