//! Port of packages/generator/src/rail/lay-layers.ts.
//!
//! The layers a stretch is searched in, and the steps through a station gate.

use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::rail::lay_rules::{
    offset_point, Cand, CandKey, ChordCache, Layers, GATE_MARGIN, GATE_POINTS, JUNCTION_THROAT_METERS, THROAT_METERS,
};
use crate::gen::road_graph::lake_dry_index::{get_lake_polygon_index, LakePolygonIndex};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};
use fmg_js::min;
use std::sync::Arc;

/// layStretch's `junctionEnds` (`{ start?: boolean; end?: boolean; throatMeters?: number }`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct JunctionEnds {
    pub start: bool,
    pub end: bool,
    pub throat_meters: Option<f64>,
}

/// `buildLayers`. `next_id` numbers the candidates made (see `Cand::id`).
#[allow(clippy::too_many_arguments)]
pub fn build_layers(
    state: &WorldState,
    cells: &[u32],
    start: [f64; 2],
    end: [f64; 2],
    start_out: Option<[f64; 2]>,
    end_out: Option<[f64; 2]>,
    junction_ends: &JunctionEnds,
    next_id: &mut u32,
) -> Layers {
    let mesh = &state.mesh;
    let mut new_cand = |lon: f64, lat: f64, key: CandKey| -> Cand {
        let id = *next_id;
        *next_id += 1;
        Cand { lon, lat, key, id }
    };
    let mut cands: Vec<Vec<Cand>> = Vec::with_capacity(cells.len() + 3);
    let mut cell_of: Vec<u32> = Vec::with_capacity(cells.len() + 3);
    let first = cells[0];
    let last = cells[cells.len() - 1];
    cands.push(vec![new_cand(start[0], start[1], CandKey::Station(first))]);
    cell_of.push(first);
    let throat = |new_cand: &mut dyn FnMut(f64, f64, CandKey) -> Cand, at: [f64; 2], dir: [f64; 2], cell: u32, tag: u8, on_track: bool| -> Option<Cand> {
        // A junction's throat is short: the branch begins curving off the track at once.
        let len0 = if on_track { junction_ends.throat_meters.unwrap_or(JUNCTION_THROAT_METERS) } else { THROAT_METERS };
        // Shorter where the station stands near its cell's edge, down to about 100 m.
        let mut m = len0;
        while m >= min(100.0, len0 / 4.0) {
            let p = offset_point(state, at[0], at[1], dir, m);
            // At a junction the throat is the track the branch runs beside: it may run on into the track's next cell.
            if on_track || find_nearest_cell(mesh, p[0], p[1], cell as f64) == cell as usize {
                return Some(new_cand(p[0], p[1], CandKey::Point { tag, n: cell, lon: p[0], lat: p[1] }));
            }
            m /= 2.0;
        }
        None
    };
    let mut throat_start = false;
    let mut throat_end = false;
    // A throat leaves by the end of the station the planner chose for it, unless that is a hairpin.
    const SIGHT_M: f64 = 30_000.0;
    let r = state.meta.planet_radius_meters;
    // `way` is cells[1..] (rev = false) or cells[..len-1] reversed (rev = true).
    let way_at = |rev: bool, k: usize| -> u32 { if rev { cells[cells.len() - 2 - k] } else { cells[1 + k] } };
    let way_len = cells.len() - 1;
    let sight = |at: [f64; 2], rev: bool| -> u32 {
        for k in 0..way_len {
            let c = way_at(rev, k) as usize;
            if haversine_meters(at[0], at[1], mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, r) >= SIGHT_M {
                return c as u32;
            }
        }
        way_at(rev, way_len - 1)
    };
    // Returns the direction and whether it was turned round (`!== dir`).
    let facing = |at: [f64; 2], dir: [f64; 2], toward_cell: u32| -> ([f64; 2], bool) {
        let cos_lat = det_cos((at[1] * std::f64::consts::PI) / 180.0);
        let dx = (mesh.cell_lon[toward_cell as usize] as f64 - at[0]) * cos_lat;
        let dy = mesh.cell_lat[toward_cell as usize] as f64 - at[1];
        let l = (dx * dx + dy * dy).sqrt();
        if l > 0.0 && (dx * dir[0] + dy * dir[1]) / l < -0.17 {
            ([-dir[0], -dir[1]], true)
        } else {
            (dir, false)
        }
    };
    let hairpin = |at: [f64; 2], dir: [f64; 2], rev: bool| -> [f64; 2] {
        let (near, turned) = facing(at, dir, way_at(rev, 0));
        if turned && facing(at, dir, sight(at, rev)).1 {
            near
        } else {
            dir
        }
    };
    let mut start_out = start_out;
    let mut end_out = end_out;
    if let Some(so) = start_out {
        if cells.len() >= 2 && !junction_ends.start {
            start_out = Some(hairpin(start, so, false));
        }
    }
    if let Some(eo) = end_out {
        if cells.len() >= 2 && !junction_ends.end {
            end_out = Some(hairpin(end, eo, true));
        }
    }
    if let Some(so) = start_out {
        if let Some(t) = throat(&mut new_cand, start, so, first, b't', junction_ends.start) {
            cands.push(vec![t]);
            cell_of.push(first);
            throat_start = true;
        }
    }
    for i in 0..cells.len().saturating_sub(1) {
        let u = cells[i];
        let v = cells[i + 1];
        let edge = get_shared_voronoi_edge(mesh, u as usize, v as usize);
        let lo = u.min(v);
        let hi = u.max(v);
        let layer: Vec<Cand> = if let Some(edge) = edge {
            let mut layer = Vec::with_capacity(GATE_POINTS);
            // Always ordered from the lower cell's view so the candidate keys are shared by both directions.
            let (a, b) = if edge.v0[0] < edge.v1[0] || (edge.v0[0] == edge.v1[0] && edge.v0[1] <= edge.v1[1]) { (edge.v0, edge.v1) } else { (edge.v1, edge.v0) };
            for j in 0..GATE_POINTS {
                let t = GATE_MARGIN + ((1.0 - 2.0 * GATE_MARGIN) * j as f64) / (GATE_POINTS - 1) as f64;
                layer.push(new_cand(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, CandKey::Gate { lo, hi, j: j as u32 }));
            }
            layer
        } else {
            let (u, v) = (u as usize, v as usize);
            vec![new_cand(
                (mesh.cell_lon[u] as f64 + mesh.cell_lon[v] as f64) / 2.0,
                (mesh.cell_lat[u] as f64 + mesh.cell_lat[v] as f64) / 2.0,
                CandKey::Mid { lo, hi },
            )]
        };
        cands.push(layer);
        cell_of.push(v);
    }
    if let Some(eo) = end_out {
        if let Some(t) = throat(&mut new_cand, end, eo, last, b'u', junction_ends.end) {
            cands.push(vec![t]);
            cell_of.push(last);
            throat_end = true;
        }
    }
    cands.push(vec![new_cand(end[0], end[1], CandKey::Station(last))]);
    Layers { cands, cell_of, throat_start, throat_end }
}

/// `GateSteps`: for three gates in a row (and the cell between the last two), by `p`, `a`, `b`:
/// the turn at the middle gate, the cost and breach of the chord on from it, and whether that chord
/// is tunnelled. NaN in `turn`: not yet worked out.
#[derive(Clone, Debug)]
pub struct GateSteps {
    pub turn: Vec<f64>,
    pub cost: Vec<f64>,
    pub breach: Vec<f64>,
    pub tunnel: Vec<u8>,
}

/// The TS key `${P[0].key}|${A[0].key}|${B[0].key}|${cell}` (gate layers only).
pub type GateStepsKey = (CandKey, CandKey, CandKey, u32);

/// `gateStepsOf(rules, key, pairs, into)`: kept for one set of rules (in `rules.gate_steps`).
/// Returns the entry of `all` (= `rules.gate_steps.borrow_mut()`).
pub fn gate_steps_of(all: &mut rustc_hash::FxHashMap<GateStepsKey, GateSteps>, key: GateStepsKey, pairs: usize, into: usize) -> &mut GateSteps {
    all.entry(key).or_insert_with(|| GateSteps {
        turn: vec![f64::NAN; pairs * into],
        cost: vec![0.0; pairs * into],
        breach: vec![0.0; pairs * into],
        tunnel: vec![0; pairs],
    })
}

/// `isGateLayer`: whether a layer's points are a gate's (fixed by the two cells it lies between), not a station's or a throat's.
pub fn is_gate_layer(layer: &[Cand]) -> bool {
    let first = layer[0].key.first_char();
    first == b'g' || first == b'm'
}

/// What lay-rules.ts `chordCache` and lay-layers.ts `DRY_CACHE` keep for one world
/// (`WeakMap<WorldState, ..>`). The caller owns ONE per world for the whole transport stage (it
/// persists across plans, like the TS WeakMaps), and passes it to every `lay_stretch` call. Chord
/// hits can change results (keys are not always injective on coordinates), so never drop or
/// recreate it mid-stage; `forget_laid_ground` empties it where the TS calls `forgetLaidGround`.
#[derive(Default)]
pub struct LaidGround {
    pub chords: ChordCache,
    pub(crate) dry: Vec<u8>,
    /// Scratch: key strings for `key_lt`, ground samples for `read_chord`.
    pub(crate) key_bufs: (String, String),
    pub(crate) samples: Vec<f64>,
    pub(crate) river_idx: Option<Arc<RiverCrossingIndex>>,
    pub(crate) lake_idx: Option<Arc<LakePolygonIndex>>,
    pub(crate) dry_idx: Option<Arc<RenderedDryLandIndex>>,
}

impl LaidGround {
    pub fn new() -> Self {
        Self::default()
    }

    /// Builds the dry-cell table and caches world spatial indices once for the whole transport stage.
    pub fn ensure_dry(&mut self, state: &WorldState) {
        if self.dry.is_empty() && state.mesh.cell_count > 0 {
            let n = state.mesh.cell_count as usize;
            self.dry = (0..n).map(|k| u8::from(state.cells.elevation_meters[k] >= 0.0 && state.cells.waterbody_id[k] == -1)).collect();
        }
        if self.river_idx.is_none() {
            self.river_idx = Some(get_river_crossing_index(state));
            self.lake_idx = Some(get_lake_polygon_index(state));
            self.dry_idx = Some(get_rendered_dry_land_index(state));
        }
    }
}

/// `forgetLaidGround`: drops the chords and dry cells kept for the world: its cells have moved (see `forget_ground`).
pub fn forget_laid_ground(laid: &mut LaidGround) {
    laid.chords.clear();
    laid.dry.clear();
    laid.river_idx = None;
    laid.lake_idx = None;
    laid.dry_idx = None;
}

/// `isDry` (call `laid.ensure_dry(state)` first).
#[inline]
pub fn is_dry(laid: &LaidGround, c: u32) -> bool {
    laid.dry[c as usize] == 1
}
