//! The layers a stretch is searched in (its stations, throats and gates), the gate steps kept
//! between plans, and the ground a stretch is laid on.

use rustc_hash::FxHashMap;
use std::sync::Arc;

use crate::core::geo::haversine_meters;
use crate::core::WorldState;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::rail::lay_cand_key::{offset_point, unit_local, Cand, CandKey, Layers};
use crate::gen::rail::lay_rules::{Chord, ChordCache, GATE_MARGIN, GATE_POINTS, JUNCTION_THROAT_METERS, THROAT_METERS};
use crate::gen::rail::lay_stretch::StretchSpec;
use crate::gen::rail::rail_water::{lerp, midpoint};
use crate::gen::road_graph::lake_dry_index::{get_lake_polygon_index, LakePolygonIndex};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use crate::gen::voronoi_geom::{find_nearest_cell, get_shared_voronoi_edge};

/// Which ends of a stretch are junctions on track (their throats run beside it), and how long a
/// junction's throat is (default `JUNCTION_THROAT_METERS`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct JunctionEnds {
    pub start: bool,
    pub end: bool,
    pub throat_meters: Option<f64>,
}

/// Headings a station with no axis may be left by, evenly round.
const FREE_THROAT_HEADINGS: usize = 16;

/// A throat leaves by the end of the station the planner chose for it unless the way this far out
/// says that is a hairpin, m.
const SIGHT_M: f64 = 30_000.0;

/// Builds one stretch's layers, numbering its candidates from `next_id`.
struct LayerBuilder<'b> {
    state: &'b WorldState,
    spec: &'b StretchSpec<'b>,
    next_id: &'b mut u32,
    layers: Layers,
}

impl LayerBuilder<'_> {
    fn cand(&mut self, [lon, lat]: [f64; 2], key: CandKey) -> Cand {
        let id = *self.next_id;
        *self.next_id += 1;
        Cand { lon, lat, key, id }
    }

    fn push(&mut self, layer: Vec<Cand>, cell: u32) {
        self.layers.cands.push(layer);
        self.layers.cell_of.push(cell);
    }

    /// Cell `k` of the way on from the start (`cells[1..]`) or, `rev`, from the end.
    fn way_at(&self, rev: bool, k: usize) -> u32 {
        let cells = self.spec.cells;
        if rev {
            cells[cells.len() - 2 - k]
        } else {
            cells[1 + k]
        }
    }

    /// The first cell of the way at least `SIGHT_M` from `at`, else its last.
    fn sight(&self, at: [f64; 2], rev: bool) -> u32 {
        let mesh = &self.state.mesh;
        let r = self.state.meta.planet_radius_meters;
        let n = self.spec.cells.len() - 1;
        let far = |c: &u32| haversine_meters(at[0], at[1], mesh.cell_lon[*c as usize] as f64, mesh.cell_lat[*c as usize] as f64, r) >= SIGHT_M;
        (0..n).map(|k| self.way_at(rev, k)).find(far).unwrap_or_else(|| self.way_at(rev, n - 1))
    }

    /// `dir`, turned round where it faces away from cell `toward`; and whether it was.
    fn facing(&self, at: [f64; 2], dir: [f64; 2], toward: u32) -> ([f64; 2], bool) {
        let mesh = &self.state.mesh;
        let cos_lat = f64::cos((at[1] * std::f64::consts::PI) / 180.0);
        let dx = (mesh.cell_lon[toward as usize] as f64 - at[0]) * cos_lat;
        let dy = mesh.cell_lat[toward as usize] as f64 - at[1];
        let l = (dx * dx + dy * dy).sqrt();
        if l > 0.0 && (dx * dir[0] + dy * dir[1]) / l < -0.17 {
            ([-dir[0], -dir[1]], true)
        } else {
            (dir, false)
        }
    }

    /// The way a throat leaves `at`: `dir`, unless both the next cell and the way further out lie behind it.
    fn unhairpinned(&self, at: [f64; 2], dir: [f64; 2], rev: bool) -> [f64; 2] {
        let (near, turned) = self.facing(at, dir, self.way_at(rev, 0));
        if turned && self.facing(at, dir, self.sight(at, rev)).1 {
            near
        } else {
            dir
        }
    }

    /// The throat end off a station at `at` along `dir`: shorter where the station stands near its
    /// cell's edge, down to about 100 m. A junction's throat is short (the branch curves off the
    /// track at once) and may run on into the track's next cell.
    fn throat(&mut self, at: [f64; 2], dir: [f64; 2], cell: u32, tag: u8, on_track: bool) -> Option<Cand> {
        let len0 = if on_track { self.spec.junction_ends.throat_meters.unwrap_or(JUNCTION_THROAT_METERS) } else { THROAT_METERS };
        let mut m = len0;
        while m >= f64::min(100.0, len0 / 4.0) {
            let p = offset_point(self.state, at[0], at[1], dir, m);
            if on_track || find_nearest_cell(&self.state.mesh, p[0], p[1], cell as f64) == cell as usize {
                return Some(self.cand(p, CandKey::point(tag, cell, p[0], p[1])));
            }
            m /= 2.0;
        }
        None
    }

    /// The throat ends a stretch end at `at` may be left by: along its axis `out`, or for a station
    /// with no axis, each throat `free_throats` gives towards the gate it meets (`toward`). None:
    /// the end has no throat (or no stretch to meet).
    fn end_throat(&mut self, at: [f64; 2], out: Option<[f64; 2]>, cell: u32, tag: u8, on_track: bool, toward: Option<&Vec<Cand>>) -> Option<Vec<Cand>> {
        match out {
            Some(dir) => self.throat(at, dir, cell, tag, on_track).map(|t| vec![t]),
            None => Some(self.free_throats(at, cell, tag, toward?)).filter(|t| !t.is_empty()),
        }
    }

    /// The throats a station with no axis may be left by: one along each of `FREE_THROAT_HEADINGS`
    /// headings, so the line may bend near the station (to cross a river there square on), and one
    /// straight towards each candidate of the gate it meets (`toward`), so it may run straight in.
    fn free_throats(&mut self, at: [f64; 2], cell: u32, tag: u8, toward: &[Cand]) -> Vec<Cand> {
        let cos_lat = f64::cos(at[1].to_radians());
        let round = (0..FREE_THROAT_HEADINGS).map(|k| {
            let a = std::f64::consts::TAU * k as f64 / FREE_THROAT_HEADINGS as f64;
            [a.cos(), a.sin()]
        });
        let straight = toward.iter().map(|c| unit_local(at[0], at[1], c.lon, c.lat, cos_lat)).filter(|d| d[0] != 0.0 || d[1] != 0.0);
        let dirs: Vec<[f64; 2]> = round.chain(straight).collect();
        dirs.into_iter().filter_map(|d| self.throat(at, d, cell, tag, false)).collect()
    }

    /// The candidates where the line crosses from cell `u` to `v`: points along their shared edge
    /// (ordered from the lower cell's view, so both directions share their keys), or their midpoint.
    fn gate(&mut self, u: u32, v: u32) -> Vec<Cand> {
        let mesh = &self.state.mesh;
        let (lo, hi) = (u.min(v), u.max(v));
        let Some(edge) = get_shared_voronoi_edge(mesh, u as usize, v as usize) else {
            let (u, v) = (u as usize, v as usize);
            let mid = midpoint([mesh.cell_lon[u] as f64, mesh.cell_lat[u] as f64], [mesh.cell_lon[v] as f64, mesh.cell_lat[v] as f64]);
            return vec![self.cand(mid, CandKey::Mid { lo, hi })];
        };
        let (a, b) = if edge.v0[0] < edge.v1[0] || (edge.v0[0] == edge.v1[0] && edge.v0[1] <= edge.v1[1]) { (edge.v0, edge.v1) } else { (edge.v1, edge.v0) };
        (0..GATE_POINTS)
            .map(|j| {
                let t = GATE_MARGIN + ((1.0 - 2.0 * GATE_MARGIN) * j as f64) / (GATE_POINTS - 1) as f64;
                self.cand(lerp(a, b, t), CandKey::Gate { lo, hi, j: j as u32 })
            })
            .collect()
    }
}

/// The layers of the stretch `spec`; `next_id` numbers the candidates made (see `Cand::id`).
pub fn build_layers(state: &WorldState, spec: &StretchSpec<'_>, next_id: &mut u32) -> Layers {
    let cells = spec.cells;
    let (first, last) = (cells[0], cells[cells.len() - 1]);
    let ends = spec.junction_ends;
    let layers = Layers { cands: Vec::with_capacity(cells.len() + 3), cell_of: Vec::with_capacity(cells.len() + 3), throat_start: false, throat_end: false };
    let mut b = LayerBuilder { state, spec, next_id, layers };
    let start = b.cand(spec.start, CandKey::Station(first));
    b.push(vec![start], first);
    let start_out = spec.start_out.map(|so| if cells.len() >= 2 && !ends.start { b.unhairpinned(spec.start, so, false) } else { so });
    let end_out = spec.end_out.map(|eo| if cells.len() >= 2 && !ends.end { b.unhairpinned(spec.end, eo, true) } else { eo });
    let gates: Vec<Vec<Cand>> = cells.windows(2).map(|w| b.gate(w[0], w[1])).collect();
    if let Some(t) = b.end_throat(spec.start, start_out, first, b't', ends.start, gates.first()) {
        b.push(t, first);
        b.layers.throat_start = true;
    }
    let end_throat = b.end_throat(spec.end, end_out, last, b'u', ends.end, gates.last());
    for (gate, w) in gates.into_iter().zip(cells.windows(2)) {
        b.push(gate, w[1]);
    }
    if let Some(t) = end_throat {
        b.push(t, last);
        b.layers.throat_end = true;
    }
    let end = b.cand(spec.end, CandKey::Station(last));
    b.layers.cands.push(vec![end]);
    b.layers
}

/// For three gates in a row (and the cell between the last two), by `p`, `a`, `b`: packed
/// `[turn, cost, breach]` per step plus a `tunnel_mask` bitmask (`GATE_POINTS^2 = 49 <= 64`) in a
/// single heap allocation instead of four. NaN in `steps[e][0]`: not yet worked out.
#[derive(Clone, Debug)]
pub struct GateSteps {
    pub steps: Vec<[f64; 3]>,
    pub tunnel_mask: u64,
}

/// The first keys of three gate layers in a row, and the cell between the last two.
pub type GateStepsKey = (CandKey, CandKey, CandKey, u32);

/// The gate steps kept under `key` (in `rules.gate_steps`), made empty when first asked for.
pub fn gate_steps_of(all: &mut rustc_hash::FxHashMap<GateStepsKey, GateSteps>, key: GateStepsKey, pairs: usize, into: usize) -> &mut GateSteps {
    debug_assert!(pairs <= 64, "GateSteps tunnel_mask assumes pairs <= 64, got {pairs}");
    all.entry(key).or_insert_with(|| GateSteps {
        steps: vec![[f64::NAN, 0.0, 0.0]; pairs * into],
        tunnel_mask: 0,
    })
}

/// Whether a layer's points are a gate's (fixed by the two cells it lies between), not a station's or a throat's.
pub fn is_gate_layer(layer: &[Cand]) -> bool {
    matches!(layer[0].key, CandKey::Gate { .. } | CandKey::Mid { .. })
}

/// The world's ground a stretch is laid on: which cells are dry land, and the water indices.
pub(crate) struct LaidWorld {
    pub(crate) dry: Vec<u8>,
    pub(crate) river_idx: Arc<RiverCrossingIndex>,
    pub(crate) lake_idx: Arc<LakePolygonIndex>,
    pub(crate) dry_idx: Arc<RenderedDryLandIndex>,
}

/// Reusable DP buffers kept across stretches inside `LayScratch`.
#[derive(Default)]
pub(crate) struct DpScratch {
    pub(crate) prev_breach: Vec<f64>,
    pub(crate) prev_cost: Vec<f64>,
    pub(crate) cur_breach: Vec<f64>,
    pub(crate) cur_cost: Vec<f64>,
    pub(crate) layer_off: Vec<usize>,
    pub(crate) back: Vec<i32>,
    pub(crate) tun: Vec<u8>,
    pub(crate) in_u: Vec<[f64; 2]>,
}

/// Scratch a stretch is laid with: ground samples for `read_chord`, per-stretch chord cache, and DP buffers.
#[derive(Default)]
pub(crate) struct LayScratch {
    pub(crate) samples: Vec<f64>,
    pub(crate) here: FxHashMap<(u32, u32), Chord>,
    pub(crate) dp: DpScratch,
}

/// What laying keeps for one world: the chords read and the ground. The caller owns ONE per world
/// for the whole transport stage (it persists across plans) and passes it to every `lay_stretch`;
/// never drop or recreate it mid-stage.
#[derive(Default)]
pub struct LaidGround {
    pub chords: ChordCache,
    pub(crate) scratch: LayScratch,
    world: Option<LaidWorld>,
}

impl LaidGround {
    /// Reads the world's dry cells and water indices, once for the whole transport stage.
    pub fn ensure_world(&mut self, state: &WorldState) {
        if self.world.is_some() {
            return;
        }
        let n = state.mesh.cell_count as usize;
        let dry = (0..n).map(|k| u8::from(state.cells.elevation_meters[k] >= 0.0 && state.cells.waterbody_id[k] == -1)).collect();
        self.world = Some(LaidWorld {
            dry,
            river_idx: get_river_crossing_index(state),
            lake_idx: get_lake_polygon_index(state),
            dry_idx: get_rendered_dry_land_index(state),
        });
    }

    /// The world read by `ensure_world`.
    pub(crate) fn world(&self) -> &LaidWorld {
        self.world.as_ref().expect("ensure_world reads the world first")
    }

    /// The parts a stretch is laid with: the world, the chords kept, and the scratch.
    pub(crate) fn parts(&mut self) -> (&LaidWorld, &mut ChordCache, &mut LayScratch) {
        (self.world.as_ref().expect("ensure_world reads the world first"), &mut self.chords, &mut self.scratch)
    }
}
