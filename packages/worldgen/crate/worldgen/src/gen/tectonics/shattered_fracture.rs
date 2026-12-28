//! Variable-aperture meandering tectonic seaways for the `shattered` landmass template (#59).
//!
//! Eliminates uniform-width brush-eraser trenches and straight Voronoi cracks by:
//! 1. Giving every continental-continental seam its own opening profile (scissor wedge, pinched
//!    sound, wide basin, or jagged fissure),
//! 2. Bending each seam's signed centerline with multi-octave FBM so channels meander naturally,
//! 3. Applying independent per-bank erosion keyed to each side's plate ID so opposite coasts
//!    never run in parallel tracks, and
//! 4. Widening rift triple junctions into organic drowned sounds.

use super::add_plate::pair_key;
use super::build_warp_grid::{clamp, smoothstep};
use super::extract_tectonic_boundaries::propagate_boundary_field;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::regime_plate_layouts::hypot_or;
use crate::core::TectonicCrustKind;
use rustc_hash::FxHashMap;

#[derive(Clone, Copy)]
enum SeamKind {
    ScissorRift,
    PinchedSound,
    WideSound,
    JaggedFissure,
}

#[derive(Clone, Copy)]
struct SeamProfile {
    pa: u32,
    pb: u32,
    kind: SeamKind,
    narrow_w: f64,
    wide_w: f64,
    pinch_s: f64,
    flip_dir: bool,
    tx: f64,
    ty: f64,
    s_min: f64,
    s_span: f64,
    salt: f64,
}

impl SeamProfile {
    fn base_half_width(&self, raw_s: f64) -> f64 {
        let s = if self.flip_dir { 1.0 - raw_s } else { raw_s };
        let s = clamp(s, 0.0, 1.0);
        match self.kind {
            SeamKind::ScissorRift => {
                // Tight navigable strait opening steadily into a broad triangular gulf/sound
                let t = s * s * (2.2 - 1.2 * s);
                self.narrow_w + (self.wide_w - self.narrow_w) * t
            }
            SeamKind::PinchedSound => {
                // Crooked narrows at `pinch_s` flaring dramatically toward both mouths
                let denom = f64::max(0.25, self.pinch_s.max(1.0 - self.pinch_s));
                let d = ((s - self.pinch_s).abs() / denom).min(1.0);
                self.narrow_w + (self.wide_w - self.narrow_w) * (d * d)
            }
            SeamKind::WideSound => {
                // Broad irregular sea channel opening between moderate and wide basins
                let swell = 0.5 - 0.5 * f64::cos(s * std::f64::consts::PI);
                self.narrow_w + (self.wide_w - self.narrow_w) * (0.35 + 0.65 * swell)
            }
            SeamKind::JaggedFissure => {
                // Tight sinuous strait punctuated by an asymmetric drowned cove/pocket
                let pocket = f64::exp(-((s - self.pinch_s) / 0.20).powi(2));
                self.narrow_w + (self.wide_w - self.narrow_w) * pocket
            }
        }
    }
}

struct SeamData {
    key: u32,
    pa: u32,
    pb: u32,
    cells: Vec<usize>,
}

/// Collects every continental-continental plate boundary seam.
fn collect_continental_seams(ctx: &TectonicTopologyFindNearestCell<'_, '_>) -> Vec<SeamData> {
    let mut by_pair: FxHashMap<u32, (u32, u32, Vec<usize>)> = FxHashMap::default();
    let mesh = ctx.mesh;
    for u in 0..ctx.n {
        let pu = ctx.args.cells.plate_id[u] as u32;
        if pu == 0 || ctx.plates[pu as usize - 1].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let v = nb as usize;
            if v <= u {
                continue;
            }
            let pv = ctx.args.cells.plate_id[v] as u32;
            if pv == pu || pv == 0 || ctx.plates[pv as usize - 1].crust_kind != TectonicCrustKind::Continental {
                continue;
            }
            let (lo, hi) = if pu < pv { (pu, pv) } else { (pv, pu) };
            let entry = by_pair.entry(pair_key(lo, hi)).or_insert_with(|| (lo, hi, Vec::new()));
            entry.2.push(u);
            entry.2.push(v);
        }
    }
    let mut seams: Vec<SeamData> = by_pair
        .into_iter()
        .filter_map(|(key, (pa, pb, mut cells))| {
            cells.sort_unstable();
            cells.dedup();
            if cells.len() >= 4 { Some(SeamData { key, pa, pb, cells }) } else { None }
        })
        .collect();
    seams.sort_by_key(|s| s.key);
    seams
}

/// Computes the seam's principal tangent axis `(tx, ty)` and longitudinal span `[s_min, s_span]`.
fn seam_axis(ctx: &TectonicTopologyFindNearestCell<'_, '_>, cells: &[usize]) -> (f64, f64, f64, f64) {
    let p0 = cells[0];
    let mut a = p0;
    let mut best_d = -1.0;
    for &c in cells {
        let d = hypot_or(ctx.cell_x[c] as f64 - ctx.cell_x[p0] as f64, ctx.cell_y[c] as f64 - ctx.cell_y[p0] as f64, 0.0);
        if d > best_d {
            best_d = d;
            a = c;
        }
    }
    let mut b = a;
    best_d = -1.0;
    for &c in cells {
        let d = hypot_or(ctx.cell_x[c] as f64 - ctx.cell_x[a] as f64, ctx.cell_y[c] as f64 - ctx.cell_y[a] as f64, 0.0);
        if d > best_d {
            best_d = d;
            b = c;
        }
    }
    let dx = ctx.cell_x[b] as f64 - ctx.cell_x[a] as f64;
    let dy = ctx.cell_y[b] as f64 - ctx.cell_y[a] as f64;
    let len = hypot_or(dx, dy, 1.0);
    let (tx, ty) = (dx / len, dy / len);
    let (mut s_min, mut s_max) = (f64::INFINITY, f64::NEG_INFINITY);
    for &c in cells {
        let s = ctx.cell_x[c] as f64 * tx + ctx.cell_y[c] as f64 * ty;
        s_min = s_min.min(s);
        s_max = s_max.max(s);
    }
    (tx, ty, s_min, (s_max - s_min).max(0.05))
}

/// Draws a varied opening profile for seam `idx` so adjacent channels mix tight straits and wide sounds.
fn build_seam_profile(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, seam: &SeamData, idx: usize) -> SeamProfile {
    let (tx, ty, s_min, s_span) = seam_axis(ctx, &seam.cells);
    let min_span = ctx.span_x.min(ctx.span_y);
    let roll = ctx.rng.next_unit();
    let (kind, narrow_w, wide_w) = if roll < 0.42 {
        (SeamKind::ScissorRift, ctx.rng.range(0.017, 0.028) * min_span, ctx.rng.range(0.075, 0.140) * min_span)
    } else if roll < 0.72 {
        (SeamKind::PinchedSound, ctx.rng.range(0.018, 0.029) * min_span, ctx.rng.range(0.068, 0.130) * min_span)
    } else if roll < 0.90 {
        (SeamKind::WideSound, ctx.rng.range(0.044, 0.068) * min_span, ctx.rng.range(0.090, 0.148) * min_span)
    } else {
        (SeamKind::JaggedFissure, ctx.rng.range(0.016, 0.026) * min_span, ctx.rng.range(0.062, 0.106) * min_span)
    };
    SeamProfile {
        pa: seam.pa,
        pb: seam.pb,
        kind,
        narrow_w,
        wide_w,
        pinch_s: ctx.rng.range(0.24, 0.76),
        flip_dir: ctx.rng.next_unit() < 0.5,
        tx,
        ty,
        s_min,
        s_span,
        salt: (idx as f64 + 1.0) * 3.17,
    }
}

/// Evaluates one meandering, asymmetrically eroded seam onto the shared cut accumulators.
fn apply_seam_cut(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    prof: &SeamProfile,
    dist: &[f32],
    max_reach: f64,
    cut_strength: &mut [f64],
    cut_width: &mut [f64],
    seam_hits: &mut [u8],
) {
    let min_span = ctx.span_x.min(ctx.span_y);
    let meander_amp = 0.048 * min_span;
    for c in 0..ctx.n {
        let d_raw = dist[c] as f64;
        if d_raw >= max_reach {
            continue;
        }
        let x = ctx.cell_x[c] as f64;
        let y = ctx.cell_y[c] as f64;
        let pid = ctx.args.cells.plate_id[c] as u32;
        // Signed distance across the Voronoi seam + sinuous centerline bend removes straight edges
        let side = if pid == prof.pa {
            1.0
        } else if pid == prof.pb {
            -1.0
        } else {
            0.0
        };
        let bend = meander_amp
            * (0.72 * ctx.noise.fbm(x * 2.5 + prof.salt * 1.3, y * 2.5 - prof.salt * 0.9, 3)
                + 0.28 * ctx.detail_noise.fbm(x * 6.2 - prof.salt, y * 6.2 + prof.salt, 2));
        let d = if side != 0.0 { (d_raw * side - bend).abs() } else { d_raw };

        let raw_s = (x * prof.tx + y * prof.ty - prof.s_min) / prof.s_span;
        let s_warp = 0.13 * ctx.noise.fbm(x * 2.2 + prof.salt, y * 2.2 - prof.salt, 2);
        let base_w = prof.base_half_width(raw_s + s_warp);
        // Independent per-plate bank erosion breaks mirror-symmetry across opposite shores
        let bank_salt = pid as f64 * 4.37 + prof.salt * 0.61;
        let bank_mod = clamp(
            0.98 + 0.74 * ctx.noise.fbm(x * 2.1 + bank_salt, y * 2.1 - bank_salt * 0.8, 3)
                + 0.28 * ctx.detail_noise.fbm(x * 5.8 - bank_salt, y * 5.8 + bank_salt, 2),
            0.44,
            2.15,
        );
        // Keep a thin minimum strait floor so major fragments stay crisply fractured without fusing
        let eff_w = f64::max(0.013 * min_span, base_w * bank_mod);
        if d < eff_w {
            let s_cut = smoothstep(eff_w, eff_w * 0.14, d);
            if s_cut > 0.18 {
                seam_hits[c] = seam_hits[c].saturating_add(1);
            }
            if s_cut > cut_strength[c] {
                cut_strength[c] = s_cut;
                cut_width[c] = eff_w;
            }
        }
    }
}

/// Carves variable-aperture meandering tectonic seaways along all continental-continental seams.
pub(super) fn carve_shattered_seaways(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let seams = collect_continental_seams(ctx);
    if seams.is_empty() {
        return;
    }
    let n = ctx.n;
    let min_span = ctx.span_x.min(ctx.span_y);
    let mut cut_strength = vec![0.0_f64; n];
    let mut cut_width = vec![0.0_f64; n];
    let mut seam_hits = vec![0u8; n];

    for (idx, seam) in seams.iter().enumerate() {
        let prof = build_seam_profile(ctx, seam, idx);
        let max_reach = prof.wide_w * 2.15 + 0.055 * min_span;
        let inten = vec![1.0; seam.cells.len()];
        let field = propagate_boundary_field(ctx.mesh, &ctx.cell_x, &ctx.cell_y, &seam.cells, &inten, max_reach, None);
        apply_seam_cut(ctx, &prof, &field.dist, max_reach, &mut cut_strength, &mut cut_width, &mut seam_hits);
    }

    for c in 0..n {
        let mut s = cut_strength[c];
        if s <= 0.001 {
            continue;
        }
        if seam_hits[c] >= 2 {
            s = (s + 0.30 * (seam_hits[c] - 1) as f64).min(1.0);
        }
        let x = ctx.cell_x[c] as f64;
        let y = ctx.cell_y[c] as f64;
        let floor_n = 0.5 + 0.5 * ctx.detail_noise.fbm(x * 6.4 - 2.3, y * 6.4 + 4.1, 2);
        let depth_t = smoothstep(0.020, 0.110, cut_width[c]);
        let sea_floor = (11.0 - 5.2 * depth_t) + floor_n * 3.0;
        let cur = ctx.args.gen.h[c] as f64;
        ctx.args.gen.h[c] = (cur * (1.0 - s) + f64::min(cur, sea_floor) * s) as f32;
    }
}
