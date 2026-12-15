//! Port of packages/generator/src/rail/lay-stretch.ts.
//!
//! Lays one stretch of track on the ground between two stations.

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::det_math::{det_acos, det_cos};
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::rail::lay_draw::draw_laid;
use crate::gen::rail::lay_layers::{build_layers, gate_steps_of, is_gate_layer, JunctionEnds, LaidGround};
use crate::gen::rail::lay_pricer::{slide_and_smooth_gates, turn_cost, Pricer};
use crate::gen::rail::lay_rules::{unit_local, Cand, Chord, ChordCache, LaidStretch, LayRules, MAX_TURN_RAD};
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::{max, min};

/// `layStretch`: lays the stretch through `cells` (stage 1's cells, in order) from `start` to `end`
/// (lon, lat). `start_out` / `end_out` are the directions (lon·cos lat, lat) the track leaves each
/// station by along its axis, or None for a station with no axis. Never fails: when no line holds
/// every rule, the least bad one is laid and `holds` is false.
///
/// `tg`: the world's one TerrainGround; `laid`: the world's one LaidGround (chordCache + DRY_CACHE).
/// `junction_ends`: TS default `{}` = `JunctionEnds::default()`; `smooth`: TS default `true`.
#[allow(clippy::too_many_arguments)]
pub fn lay_stretch(
    state: &WorldState,
    tg: &TerrainGround,
    laid: &mut LaidGround,
    rules: &LayRules,
    cells: &[u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    junction_ends: &JunctionEnds,
    smooth: bool,
) -> LaidStretch {
    laid.ensure_dry(state);
    let river_idx = laid.river_idx.clone().expect("ensure_dry initializes river_idx");
    let lake_idx = laid.lake_idx.clone().expect("ensure_dry initializes lake_idx");
    let dry_idx = laid.dry_idx.clone().expect("ensure_dry initializes dry_idx");
    lay_stretch_core(
        state,
        tg,
        &laid.dry,
        None,
        &mut laid.chords,
        &mut laid.key_bufs,
        &mut laid.samples,
        &river_idx,
        &lake_idx,
        &dry_idx,
        rules,
        cells,
        start,
        end,
        start_out,
        end_out,
        junction_ends,
        smooth,
    )
}

/// Core stretch-laying routine taking borrowed `Sync` world indices + caller-owned scratch/chords,
/// so `emit_routes_par` can lay independent stretches in parallel across Rayon threads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn lay_stretch_core(
    state: &WorldState,
    tg: &TerrainGround,
    dry: &[u8],
    parent_chords: Option<&ChordCache>,
    chords_cache: &mut ChordCache,
    key_bufs: &mut (String, String),
    samples: &mut Vec<f64>,
    river_idx: &RiverCrossingIndex,
    lake_idx: &LakePolygonIndex,
    dry_idx: &RenderedDryLandIndex,
    rules: &LayRules,
    cells: &[u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    junction_ends: &JunctionEnds,
    smooth: bool,
) -> LaidStretch {
    let mut next_id: u32 = 0;
    let layers = build_layers(state, cells, start, end, start_out, end_out, junction_ends, &mut next_id);
    let cands = &layers.cands;
    let cell_of = &layers.cell_of;
    let (throat_start, throat_end) = (layers.throat_start, layers.throat_end);
    let l = cands.len();
    let mut pr = Pricer {
        state,
        tg,
        rules,
        dry,
        parent_chords,
        chords: chords_cache,
        key_bufs,
        samples,
        river_idx,
        lake_idx,
        dry_idx,
        here: FxHashMap::default(),
    };

    // DP over (layer, candidate, previous candidate). Breaches are minimised first, then cost.
    // Reuse ping-pong layer buffers & flat back/tunnel tables instead of 4 heap Vecs per layer.
    const BIG: f64 = 1e12;
    let mut prev_breach: Vec<f64> = Vec::with_capacity(64);
    prev_breach.push(0.0);
    let mut prev_cost: Vec<f64> = Vec::with_capacity(64);
    prev_cost.push(0.0);
    let mut cur_breach: Vec<f64> = Vec::with_capacity(64);
    let mut cur_cost: Vec<f64> = Vec::with_capacity(64);
    let mut layer_off: Vec<usize> = Vec::with_capacity(l + 1);
    layer_off.push(0);
    let mut back_buf: Vec<i32> = Vec::with_capacity(l * 49);
    back_buf.push(-1);
    let mut tun_buf: Vec<u8> = Vec::with_capacity(l * 49);
    tun_buf.push(0);
    layer_off.push(1);
    let mut prev_k = 1usize; // candidates of layer i-1 (for layer 0: one virtual predecessor)
    let mut in_u: Vec<[f64; 2]> = Vec::new();
    {
        let mut gate_steps = rules.gate_steps.borrow_mut();
        for i in 1..l {
            let a_layer = &cands[i - 1];
            let b_layer = &cands[i];
            let ka = a_layer.len();
            let kb = b_layer.len();
            let cells_layer = kb * ka;
            cur_breach.clear();
            cur_breach.resize(cells_layer, BIG);
            cur_cost.clear();
            cur_cost.resize(cells_layer, BIG);
            let cur_off = back_buf.len();
            back_buf.resize(cur_off + cells_layer, -1i32);
            tun_buf.resize(cur_off + cells_layer, 0u8);
            let prev_tun_off = layer_off[i - 1];
            let cell = cell_of[i - 1];
            let p_layer: Option<&Vec<Cand>> = if i >= 2 { Some(&cands[i - 2]) } else { None };
            // Between three gates the turn and the chord's cost are the same every time these cells are laid: kept.
            let mut steps = match p_layer {
                Some(p) if is_gate_layer(p) && is_gate_layer(a_layer) && is_gate_layer(b_layer) => {
                    Some(gate_steps_of(&mut gate_steps, (p[0].key, a_layer[0].key, b_layer[0].key, cell), ka * kb, prev_k))
                }
                _ => None,
            };
            for a in 0..ka {
                let mut cos_lat_a = 0.0;
                let mut have_in_u = false;
                for b in 0..kb {
                    let mut best_br = BIG;
                    let mut best_c = BIG;
                    let mut best_p: i32 = -1;
                    let mut best_tun: u8 = 0;
                    // The chord A[a]→B[b] is the same whichever way the line came in: read when first wanted.
                    let mut ch_ab: Option<Chord> = None;
                    // `chordCostOf` of that chord when the turn into it does not matter (see `chord_cost_turnless`).
                    let mut turnless: Option<Option<(f64, f64)>> = None;
                    let mut out_v: Option<[f64; 2]> = None;
                    let pair = a * kb + b;
                    for p in 0..prev_k {
                        let sb = prev_breach[a * prev_k + p];
                        if sb >= BIG {
                            continue;
                        }
                        let mut turn = 0.0;
                        let cc: f64;
                        let cb: f64;
                        let is_tun: u8;
                        let at = pair * prev_k + p;
                        let cached = match steps.as_deref() {
                            Some(s) if !s.turn[at].is_nan() => Some((s.turn[at], s.cost[at], s.breach[at], s.tunnel[pair])),
                            _ => None,
                        };
                        if let Some((t, c0, b0, tn)) = cached {
                            turn = t;
                            cc = c0;
                            cb = b0;
                            is_tun = tn;
                        } else {
                            if let Some(pl) = p_layer {
                                if !have_in_u {
                                    cos_lat_a = det_cos((a_layer[a].lat * std::f64::consts::PI) / 180.0);
                                    in_u.clear();
                                    for q in 0..prev_k {
                                        in_u.push(unit_local(pl[q].lon, pl[q].lat, a_layer[a].lon, a_layer[a].lat, cos_lat_a));
                                    }
                                    have_in_u = true;
                                }
                                let ov = *out_v.get_or_insert_with(|| unit_local(a_layer[a].lon, a_layer[a].lat, b_layer[b].lon, b_layer[b].lat, cos_lat_a));
                                turn = det_acos(max(-1.0, min(1.0, in_u[p][0] * ov[0] + in_u[p][1] * ov[1])));
                            }
                            let ch = match ch_ab {
                                Some(c) => c,
                                None => {
                                    let c = pr.chord_of(&a_layer[a], &b_layer[b]);
                                    ch_ab = Some(c);
                                    c
                                }
                            };
                            let flat = *turnless.get_or_insert_with(|| pr.chord_cost_turnless(&ch, cell));
                            let priced = match flat {
                                Some(x) => x,
                                None => pr.chord_cost_of(&ch, cell, turn),
                            };
                            cc = priced.0;
                            cb = priced.1;
                            is_tun = u8::from(ch.tunnel_meters > 0.0 && rules.tunnel_grade.is_some() && ch.sustained_grade > rules.ruling_gradient && pr.is_dry_cell(cell));
                            if let Some(s) = steps.as_deref_mut() {
                                s.turn[at] = turn;
                                s.cost[at] = cc;
                                s.breach[at] = cb;
                                s.tunnel[pair] = is_tun;
                            }
                        }
                        let mut br = sb;
                        if turn > MAX_TURN_RAD {
                            br += 1.0 + (turn - MAX_TURN_RAD);
                        }
                        br += cb;
                        // Two tunnels back to back are one tunnel: together they keep to the cap.
                        if is_tun != 0 && tun_buf[prev_tun_off + a * prev_k + p] == 1 {
                            if let Some(pl) = p_layer {
                                let ch = match ch_ab {
                                    Some(c) => c,
                                    None => {
                                        let c = pr.chord_of(&a_layer[a], &b_layer[b]);
                                        ch_ab = Some(c);
                                        c
                                    }
                                };
                                let before = pr.chord_of(&pl[p], &a_layer[a]);
                                if before.tunnel_to >= 0.999 && ch.tunnel_from <= 0.001 && before.tunnel_meters + ch.tunnel_meters > rules.tunnel_cap_meters(state, cell) {
                                    br += 1.0;
                                }
                            }
                        }
                        let c = prev_cost[a * prev_k + p] + cc + turn_cost(turn);
                        if br < best_br - 1e-9 || ((br - best_br).abs() <= 1e-9 && c < best_c) {
                            best_br = br;
                            best_c = c;
                            best_p = p as i32;
                            best_tun = is_tun;
                        }
                    }
                    cur_breach[b * ka + a] = best_br;
                    cur_cost[b * ka + a] = best_c;
                    back_buf[cur_off + b * ka + a] = best_p;
                    tun_buf[cur_off + b * ka + a] = best_tun;
                }
            }
            std::mem::swap(&mut prev_breach, &mut cur_breach);
            std::mem::swap(&mut prev_cost, &mut cur_cost);
            layer_off.push(back_buf.len());
            prev_k = ka;
        }
    }
    // The last layer has one candidate (the end station).
    let mut best_a = 0usize;
    for a in 1..prev_k {
        let br = prev_breach[a];
        let bb = prev_breach[best_a];
        if br < bb - 1e-9 || ((br - bb).abs() <= 1e-9 && prev_cost[a] < prev_cost[best_a]) {
            best_a = a;
        }
    }
    let holds = prev_breach[best_a] < 1e-9;
    // Walk back.
    let mut pick = vec![0usize; l];
    pick[l - 1] = 0;
    pick[l - 2] = best_a;
    let mut i = l - 1;
    while i >= 2 {
        let b = pick[i];
        let a = pick[i - 1];
        let ka = cands[i - 1].len();
        pick[i - 2] = back_buf[layer_off[i] + b * ka + a] as usize;
        i -= 1;
    }
    let mut pts: Vec<Cand> = pick.iter().enumerate().map(|(i, &k)| cands[i][k]).collect();
    slide_and_smooth_gates(&mut pr, cands, cell_of, &pick, &mut pts, &mut next_id, smooth);
    let mut chords: Vec<Chord> = Vec::with_capacity(l - 1);
    for i in 0..l - 1 {
        chords.push(pr.chord_of(&pts[i], &pts[i + 1]));
    }
    let tunnel_on: Vec<bool> = chords
        .iter()
        .enumerate()
        .map(|(i, ch)| rules.tunnel_grade.is_some() && ch.tunnel_meters > 0.0 && ch.sustained_grade > rules.ruling_gradient && pr.is_dry_cell(cell_of[i]))
        .collect();
    draw_laid(state, tg, rules, &pts, &chords, &tunnel_on, cell_of, holds, throat_start, throat_end, junction_ends)
}
