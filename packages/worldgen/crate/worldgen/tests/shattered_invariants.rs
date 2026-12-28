//! Structural, channel-variance, and diversity invariants for the `shattered` template (#59).

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashSet};
use fmg_worldgen::core::{
    LandmassTemplate, MapAspectId, MapFormatId, MapOrientation, TectonicBoundaryKind,
    WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::mesh::{format_id_of, landmass_orientation, sheet_spans};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;

const SEEDS: [u32; 16] = [1, 2, 3, 7, 13, 14, 21, 41, 42, 77, 99, 101, 256, 777, 2026, 215_935];

fn make_shattered_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
}

fn make_shattered(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_shattered_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Shattered),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    )
}

#[derive(Debug)]
struct ShatteredMetrics {
    land_frac: f64,
    boundary_land_count: usize,
    rim3_land_frac: f64,
    comp_count: usize,
    major_comp_count: usize,
    medium_comp_count: usize,
    largest_comp_frac: f64,
    top3_comp_frac: f64,
    channel_samples: usize,
    channel_p10: f64,
    channel_p90: f64,
    channel_p90_p10: f64,
    channel_cv: f64,
    lowland_frac: f64,
    mountain_frac: f64,
    max_elev: f32,
}

fn land_components(state: &WorldState) -> (Vec<i32>, Vec<usize>) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let mut comp = vec![-1i32; n];
    let mut sizes = Vec::new();
    for c in 0..n {
        if elev[c] < 0.0 || comp[c] != -1 {
            continue;
        }
        let id = sizes.len() as i32;
        let mut q = vec![c];
        comp[c] = id;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if comp[nb] == -1 && elev[nb] >= 0.0 {
                    comp[nb] = id;
                    q.push(nb);
                }
            }
        }
        sizes.push(q.len());
    }
    (comp, sizes)
}

#[derive(Copy, Clone)]
struct QueueNode {
    dist: f64,
    cell: usize,
    comp: i32,
    src_x: f64,
    src_y: f64,
}

impl Eq for QueueNode {}
impl PartialEq for QueueNode {
    fn eq(&self, other: &Self) -> bool {
        self.dist == other.dist && self.cell == other.cell && self.comp == other.comp
    }
}
impl Ord for QueueNode {
    fn cmp(&self, other: &Self) -> Ordering {
        other.dist.total_cmp(&self.dist)
    }
}
impl PartialOrd for QueueNode {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Copy, Clone)]
struct NearestComp {
    dist: f64,
    comp: i32,
    src_x: f64,
    src_y: f64,
}

impl Default for NearestComp {
    fn default() -> Self {
        Self { dist: f64::INFINITY, comp: -1, src_x: 0.0, src_y: 0.0 }
    }
}

fn update_two_nearest(first: &mut [NearestComp], second: &mut [NearestComp], node: QueueNode) -> bool {
    let c = node.cell;
    let entry = NearestComp { dist: node.dist, comp: node.comp, src_x: node.src_x, src_y: node.src_y };
    if first[c].comp == node.comp {
        if node.dist < first[c].dist {
            first[c] = entry;
            return true;
        }
        return false;
    }
    if node.dist < first[c].dist {
        second[c] = first[c];
        first[c] = entry;
        return true;
    }
    if second[c].comp == node.comp {
        if node.dist < second[c].dist {
            second[c] = entry;
            return true;
        }
        return false;
    }
    if node.dist < second[c].dist {
        second[c] = entry;
        return true;
    }
    false
}

fn run_two_nearest_ocean_dijkstra(
    state: &WorldState,
    comp: &[i32],
    sizes: &[usize],
    min_sig: usize,
    max_half: f64,
    sx: f64,
    sy: f64,
) -> (Vec<NearestComp>, Vec<NearestComp>) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let cu = mesh.canonical_cell_u.as_deref().unwrap();
    let cv = mesh.canonical_cell_v.as_deref().unwrap();
    let cx = |c: usize| cu[c] as f64 * sx;
    let cy = |c: usize| cv[c] as f64 * sy;
    let mut first = vec![NearestComp::default(); n];
    let mut second = vec![NearestComp::default(); n];
    let mut heap: BinaryHeap<QueueNode> = BinaryHeap::new();

    for c in 0..n {
        if state.cells.elevation_meters[c] >= 0.0 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let cid = comp[nb as usize];
            if cid >= 0 && sizes[cid as usize] >= min_sig {
                let d = ((cx(c) - cx(nb as usize)).powi(2) + (cy(c) - cy(nb as usize)).powi(2)).sqrt() * 0.5;
                heap.push(QueueNode { dist: d, cell: c, comp: cid, src_x: cx(nb as usize), src_y: cy(nb as usize) });
            }
        }
    }
    while let Some(node) = heap.pop() {
        if node.dist > max_half || !update_two_nearest(&mut first, &mut second, node) {
            continue;
        }
        let c = node.cell;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if state.cells.elevation_meters[nb] >= 0.0 {
                continue;
            }
            let nd = node.dist + ((cx(nb) - cx(c)).powi(2) + (cy(nb) - cy(c)).powi(2)).sqrt();
            if nd <= max_half && (nd < second[nb].dist || first[nb].comp == node.comp) {
                heap.push(QueueNode { dist: nd, cell: nb, comp: node.comp, src_x: node.src_x, src_y: node.src_y });
            }
        }
    }
    (first, second)
}

fn measure_channel_widths(state: &WorldState, comp: &[i32], sizes: &[usize], land: usize) -> Vec<f64> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let (sx, sy) = sheet_spans(format_id_of(&state.meta), landmass_orientation(&state.meta));
    let cu = mesh.canonical_cell_u.as_deref().unwrap();
    let cv = mesh.canonical_cell_v.as_deref().unwrap();
    let cx = |c: usize| cu[c] as f64 * sx;
    let cy = |c: usize| cv[c] as f64 * sy;
    let min_sig = ((land as f64 * 0.012).round() as usize).max(4);
    let min_major = ((land as f64 * 0.04).round() as usize).max(12);
    let avg_step = ((sx * sy) / n as f64).sqrt();
    let max_half = 0.28 * sx.min(sy);
    let (first, second) = run_two_nearest_ocean_dijkstra(state, comp, sizes, min_sig, max_half, sx, sy);

    let mut widths = Vec::new();
    for c in 0..n {
        if state.cells.elevation_meters[c] >= 0.0 {
            continue;
        }
        let (f, s) = (first[c], second[c]);
        if f.comp < 0 || s.comp < 0 || f.comp == s.comp {
            continue;
        }
        if sizes[f.comp as usize] < min_major && sizes[s.comp as usize] < min_major {
            continue;
        }
        if (s.dist - f.dist).abs() > avg_step * 1.35 {
            continue;
        }
        let (v1x, v1y) = (f.src_x - cx(c), f.src_y - cy(c));
        let (v2x, v2y) = (s.src_x - cx(c), s.src_y - cy(c));
        let l1 = (v1x * v1x + v1y * v1y).sqrt().max(1e-6);
        let l2 = (v2x * v2x + v2y * v2y).sqrt().max(1e-6);
        if (v1x * v2x + v1y * v2y) / (l1 * l2) <= 0.25 {
            widths.push(f.dist + s.dist);
        }
    }
    widths.sort_by(|a, b| a.total_cmp(b));
    widths
}

fn measure_shattered(state: &WorldState) -> ShatteredMetrics {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let cu = mesh.canonical_cell_u.as_deref().unwrap();
    let cv = mesh.canonical_cell_v.as_deref().unwrap();

    let (mut land, mut boundary_land_count, mut rim3, mut rim3_land) = (0usize, 0usize, 0usize, 0usize);
    let (mut lowland, mut mountain, mut max_elev) = (0usize, 0usize, f32::NEG_INFINITY);
    for c in 0..n {
        let ed = cu[c].min(1.0 - cu[c]).min(cv[c]).min(1.0 - cv[c]);
        let is_land = elev[c] >= 0.0;
        if ed < 0.03 {
            rim3 += 1;
            if is_land { rim3_land += 1; }
        }
        if !is_land { continue; }
        land += 1;
        if mesh.cell_boundary_flags[c] == 1 { boundary_land_count += 1; }
        if elev[c] < 600.0 { lowland += 1; }
        if elev[c] >= 1200.0 { mountain += 1; }
        max_elev = max_elev.max(elev[c]);
    }
    let (comp, sizes) = land_components(state);
    let mut sorted = sizes.clone();
    sorted.sort_by(|a, b| b.cmp(a));
    let major_thresh = ((land as f64 * 0.045).round() as usize).max(12);
    let med_thresh = ((land as f64 * 0.012).round() as usize).max(4);
    let major_comp_count = sorted.iter().filter(|&&s| s >= major_thresh).count();
    let medium_comp_count = sorted.iter().filter(|&&s| s >= med_thresh && s < major_thresh).count();
    let largest_comp_frac = sorted.first().copied().unwrap_or(0) as f64 / land.max(1) as f64;
    let top3_comp_frac = sorted.iter().take(3).sum::<usize>() as f64 / land.max(1) as f64;

    let widths = measure_channel_widths(state, &comp, &sizes, land);
    let pct = |p: f64| -> f64 {
        if widths.is_empty() { 0.0 } else { widths[((widths.len() - 1) as f64 * p).round() as usize] }
    };
    let mean = if widths.is_empty() { 0.0 } else { widths.iter().sum::<f64>() / widths.len() as f64 };
    let var = if widths.is_empty() { 0.0 } else { widths.iter().map(|w| (w - mean).powi(2)).sum::<f64>() / widths.len() as f64 };
    let (p10, p90) = (pct(0.10), pct(0.90));
    ShatteredMetrics {
        land_frac: land as f64 / n as f64,
        boundary_land_count,
        rim3_land_frac: rim3_land as f64 / rim3.max(1) as f64,
        comp_count: sizes.len(),
        major_comp_count,
        medium_comp_count,
        largest_comp_frac,
        top3_comp_frac,
        channel_samples: widths.len(),
        channel_p10: p10,
        channel_p90: p90,
        channel_p90_p10: if p10 > 1e-6 { p90 / p10 } else { 0.0 },
        channel_cv: if mean > 1e-6 { var.sqrt() / mean } else { 0.0 },
        lowland_frac: lowland as f64 / land.max(1) as f64,
        mountain_frac: mountain as f64 / land.max(1) as f64,
        max_elev,
    }
}

fn assert_shattered_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) {
    let m = measure_shattered(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.21..=0.41).contains(&m.land_frac), "land_frac out of range: {ctx}");
    assert_eq!(m.boundary_land_count, 0, "sea-ringed shattered touched border: {ctx}");
    assert!(m.rim3_land_frac <= 0.01, "land crowded the 3% rim: {ctx}");
    assert!(m.major_comp_count + m.medium_comp_count >= 5, "too few distinct landmasses: {ctx}");
    assert!(m.comp_count >= 6, "expected fractured islands & splinters: {ctx}");
    assert!(m.largest_comp_frac >= 0.16 && m.largest_comp_frac <= 0.75, "dominant fragment share out of shattered band: {ctx}");
    assert!(m.top3_comp_frac >= 0.45, "too pulverized into uniform dust: {ctx}");
    if cells >= 4000 {
        assert!(m.channel_samples >= 60, "expected rich internal seaways: {ctx}");
        assert!(m.channel_p10 <= 0.062, "no narrow straits — smells like uniform wide eraser lanes: {ctx}");
        assert!(m.channel_p90 >= 0.145, "no wide sounds/bays: {ctx}");
        assert!(m.channel_p90_p10 >= 2.75, "channel widths too uniform (brush-eraser pattern): {ctx}");
        assert!(m.channel_cv >= 0.42, "channel CV too low (brush-eraser pattern): {ctx}");
    }
    assert!(m.lowland_frac >= 0.40, "expected substantial lowlands: {ctx}");
    assert!(m.mountain_frac >= 0.01 && m.mountain_frac <= 0.32, "mountain relief out of band: {ctx}");
    assert!(m.max_elev >= 1600.0, "expected alpine relief on shattered highlands: {ctx}");
}

/// Samples a `16×12` binary land grid in canonical `(u, v)` to measure pairwise layout diversity.
fn coarse_land_grid(state: &WorldState) -> [u8; 192] {
    let cu = state.mesh.canonical_cell_u.as_deref().unwrap();
    let cv = state.mesh.canonical_cell_v.as_deref().unwrap();
    let elev = &state.cells.elevation_meters;
    let mut land = [0u16; 192];
    let mut tot = [0u16; 192];
    for c in 0..state.mesh.cell_count as usize {
        let gx = ((cu[c] * 16.0).floor() as usize).min(15);
        let gy = ((cv[c] * 12.0).floor() as usize).min(11);
        let idx = gy * 16 + gx;
        tot[idx] += 1;
        if elev[c] >= 0.0 {
            land[idx] += 1;
        }
    }
    let mut mask = [0u8; 192];
    for i in 0..192 {
        if tot[i] > 0 && (land[i] as f64 / tot[i] as f64) >= 0.45 {
            mask[i] = 1;
        }
    }
    mask
}

#[test]
fn shattered_generates_organically_fractured_diverse_worlds_across_seeds() {
    let mut grids = Vec::with_capacity(SEEDS.len());
    let mut top1s = Vec::with_capacity(SEEDS.len());
    let mut maj_set: HashSet<usize> = HashSet::new();
    let mut total_comps = 0usize;

    for seed in SEEDS {
        let state = make_shattered(seed, 4000, MapAspectId::R16x9);
        assert_shattered_standard(seed, 4000, MapAspectId::R16x9, &state);
        let m = measure_shattered(&state);
        top1s.push(m.largest_comp_frac);
        maj_set.insert(m.major_comp_count);
        total_comps += m.comp_count;
        grids.push(coarse_land_grid(&state));

        assert!(state.tectonic_plates.len() >= 8, "seed={seed}: expected >=8 plates");
        let has_div = state.tectonic_boundaries.iter().any(|b| {
            matches!(b.kind, TectonicBoundaryKind::DivergentRift | TectonicBoundaryKind::DivergentRidge)
        });
        assert!(has_div, "seed={seed}: expected divergent rifting boundaries");
        assert!(state.volcanoes.len() >= 6, "seed={seed}: expected >=6 volcanoes, got {}", state.volcanoes.len());
    }

    let min_t1 = top1s.iter().copied().fold(f64::INFINITY, f64::min);
    let max_t1 = top1s.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    assert!(max_t1 - min_t1 >= 0.18, "expected varied major-vs-minor ratios across seeds, got [{min_t1:.3}, {max_t1:.3}]");
    assert!(maj_set.len() >= 3, "expected varied major fragment counts across seeds, got {maj_set:?}");
    assert!(total_comps >= SEEDS.len() * 10, "expected rich secondary/splinter islands across seeds");

    // Anti-cookie-cutter check: pairwise spatial land-mask IoU across seeds must stay genuinely distinct
    let (mut sum_iou, mut max_iou, mut pairs) = (0.0, 0.0f64, 0usize);
    for i in 0..grids.len() {
        for j in (i + 1)..grids.len() {
            let mut inter = 0usize;
            let mut union = 0usize;
            for k in 0..192 {
                if grids[i][k] == 1 && grids[j][k] == 1 { inter += 1; }
                if grids[i][k] == 1 || grids[j][k] == 1 { union += 1; }
            }
            let iou = inter as f64 / union.max(1) as f64;
            sum_iou += iou;
            max_iou = max_iou.max(iou);
            pairs += 1;
        }
    }
    let mean_iou = sum_iou / pairs.max(1) as f64;
    assert!(mean_iou <= 0.50 && max_iou <= 0.72, "seeds look too cookie-cutter (mean_iou={mean_iou:.3}, max_iou={max_iou:.3})");
}

#[test]
fn shattered_holds_across_preview_standard_and_full_resolutions() {
    for cells in [1000u32, 4000, 32000] {
        for seed in [1u32, 42, 2026] {
            let state = make_shattered(seed, cells, MapAspectId::R16x9);
            assert_shattered_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
}

#[test]
fn shattered_holds_across_landscape_4x3_and_portrait_aspects() {
    for aspect in [MapAspectId::R16x9, MapAspectId::R4x3, MapAspectId::R3x4, MapAspectId::R9x16] {
        for seed in [1u32, 7, 42, 101, 2026, 215_935] {
            let state = make_shattered(seed, 4000, aspect);
            assert_shattered_standard(seed, 4000, aspect, &state);
        }
    }
}

#[test]
fn shattered_locked_rotation_preserves_exact_elevations() {
    let make = |turns: f64| {
        make_shattered_with(
            42,
            WorldGenerationOverrides {
                target_cell_count: Some(4000),
                template: Some(LandmassTemplate::Shattered),
                format_id: Some(MapFormatId::R16x9),
                rotation_quarter_turns: Some(turns),
                landmass_orientation: Some(MapOrientation::Landscape),
                ..Default::default()
            },
        )
    };
    let a = make(0.0);
    let b = make(1.0);
    assert_eq!(a.mesh.cell_count, b.mesh.cell_count);
    assert_eq!(a.cells.elevation_meters, b.cells.elevation_meters);
}

#[allow(dead_code)]
fn render_state_rgba(state: &WorldState, w: usize, h: usize) -> Vec<u8> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let cu = mesh.canonical_cell_u.as_deref().unwrap();
    let cv = mesh.canonical_cell_v.as_deref().unwrap();
    let elev = &state.cells.elevation_meters;
    let (gx, gy) = (48usize, 48usize);
    let mut bins: Vec<Vec<usize>> = vec![Vec::new(); gx * gy];
    for c in 0..n {
        let bx = ((cu[c] * gx as f32).floor() as usize).min(gx - 1);
        let by = ((cv[c] * gy as f32).floor() as usize).min(gy - 1);
        bins[by * gx + bx].push(c);
    }
    let mut out = vec![0u8; w * h * 4];
    for py in 0..h {
        let v = 1.0 - (py as f64 + 0.5) / h as f64;
        let by = ((v * gy as f64).floor() as usize).min(gy - 1);
        for px in 0..w {
            let u = (px as f64 + 0.5) / w as f64;
            let bx = ((u * gx as f64).floor() as usize).min(gx - 1);
            let (mut best, mut best_d) = (0usize, f64::INFINITY);
            for yy in by.saturating_sub(2)..=(by + 2).min(gy - 1) {
                for xx in bx.saturating_sub(2)..=(bx + 2).min(gx - 1) {
                    for &c in &bins[yy * gx + xx] {
                        let d = (cu[c] as f64 - u).powi(2) + (cv[c] as f64 - v).powi(2);
                        if d < best_d {
                            best_d = d;
                            best = c;
                        }
                    }
                }
            }
            let e = elev[best] as f64;
            let [r, g, b]: [u8; 3] = if e < -1500.0 {
                [26, 62, 108]
            } else if e < -300.0 {
                [46, 98, 148]
            } else if e < 0.0 {
                [88, 152, 192]
            } else if e < 250.0 {
                [152, 186, 118]
            } else if e < 700.0 {
                [194, 196, 128]
            } else if e < 1400.0 {
                [188, 156, 108]
            } else if e < 2400.0 {
                [150, 116, 88]
            } else {
                [232, 228, 224]
            };
            let o = (py * w + px) * 4;
            out[o..o + 4].copy_from_slice(&[r, g, b, 255]);
        }
    }
    out
}

#[test]
#[ignore]
fn dump_shattered_visuals() {
    let dir = std::env::var("SHATTERED_DUMP_DIR").unwrap_or_else(|_| "/tmp/shattered_dump".to_string());
    std::fs::create_dir_all(&dir).unwrap();
    for (label, aspect, w, h, seeds) in [
        ("landscape", MapAspectId::R16x9, 480usize, 270usize, &[1u32, 2, 7, 42, 101, 2026][..]),
        ("portrait", MapAspectId::R9x16, 270usize, 480usize, &[1u32, 7, 42, 2026][..]),
        ("4x3", MapAspectId::R4x3, 360usize, 270usize, &[7u32, 42, 101, 2026][..]),
    ] {
        for &seed in seeds {
            let st = make_shattered(seed, 4000, aspect);
            let rgba = render_state_rgba(&st, w, h);
            std::fs::write(format!("{dir}/{label}_{seed}_{w}x{h}.rgba"), rgba).unwrap();
        }
    }
}
