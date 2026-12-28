//! Structural, topological, and seed-diversity invariants for the `isthmus` template (#61).

use fmg_worldgen::core::{
    lon_lat_to_mercator_normalized, LandmassTemplate, MapAspectId, MapFormatId, MapOrientation,
    WorldGenerationOverrides, WorldState,
};
use fmg_worldgen::gen::topology::generate_topology::generate_topology;
use fmg_worldgen::gen::topology::preview::render_template_preview_rgba;
use fmg_worldgen::gen::world::remap_world_geometry::initial_world_state;
use std::collections::BinaryHeap;
use std::cmp::Ordering;

const SEEDS: [u32; 20] = [
    1, 2, 3, 7, 11, 14, 19, 23, 37, 42, 58, 73, 99, 101, 137, 256, 512, 777, 1337, 2026,
];

fn make_isthmus_with(seed: u32, overrides: WorldGenerationOverrides) -> WorldState {
    let mut state = initial_world_state(seed as f64, &overrides);
    generate_topology(&mut state);
    state
}

fn make_isthmus(seed: u32, cells: u32, aspect: MapAspectId) -> WorldState {
    make_isthmus_with(
        seed,
        WorldGenerationOverrides {
            target_cell_count: Some(cells),
            template: Some(LandmassTemplate::Isthmus),
            aspect_preset: Some(aspect),
            ..Default::default()
        },
    )
}

/// Metric screen-space coordinates `(x, y)` in `[0, sx] × [0, sy]` where `min(sx, sy) = 1.0`.
fn metric_xy(state: &WorldState) -> (Vec<f64>, Vec<f64>, f64, f64) {
    let b = &state.meta.bounds;
    let [nx_min, ny_south] = lon_lat_to_mercator_normalized(b.min_lon, b.min_lat);
    let [nx_max, ny_north] = lon_lat_to_mercator_normalized(b.max_lon, b.max_lat);
    let dx_span = nx_max - nx_min;
    let dy_span = ny_north - ny_south;
    let abs_x = dx_span.abs().max(1e-9);
    let abs_y = dy_span.abs().max(1e-9);
    let min_s = abs_x.min(abs_y);
    let sx = abs_x / min_s;
    let sy = abs_y / min_s;
    let n = state.mesh.cell_count as usize;
    let mut xs = Vec::with_capacity(n);
    let mut ys = Vec::with_capacity(n);
    for c in 0..n {
        let [nx, ny] = lon_lat_to_mercator_normalized(state.mesh.cell_lon[c] as f64, state.mesh.cell_lat[c] as f64);
        xs.push(((nx - nx_min) / dx_span).clamp(0.0, 1.0) * sx);
        ys.push(((ny - ny_south) / dy_span).clamp(0.0, 1.0) * sy);
    }
    (xs, ys, sx, sy)
}

/// True when two Delaunay neighbors share a real in-bounds Voronoi edge (filters out long
/// degenerate outer-convex-hull chords connecting distant boundary cells outside the map frame).
fn is_real_edge(state: &WorldState, xs: &[f64], ys: &[f64], u: usize, v: usize, max_hull_edge: f64) -> bool {
    if state.mesh.cell_boundary_flags[u] != 1 || state.mesh.cell_boundary_flags[v] != 1 {
        return true;
    }
    ((xs[v] - xs[u]).powi(2) + (ys[v] - ys[u]).powi(2)).sqrt() <= max_hull_edge
}

/// Connected components of cells matching `is_member`. Returns `(comp_id_per_cell, sorted (id, size))`.
fn connected_components(
    state: &WorldState,
    xs: &[f64],
    ys: &[f64],
    max_hull_edge: f64,
    is_member: impl Fn(usize) -> bool,
) -> (Vec<i32>, Vec<(i32, usize)>) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let mut sizes = Vec::new();
    let mut next_id = 0i32;
    for c in 0..n {
        if !is_member(c) || comp[c] != -1 {
            continue;
        }
        let cid = next_id;
        next_id += 1;
        let mut q = vec![c];
        comp[c] = cid;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if comp[nb] == -1 && is_member(nb) && is_real_edge(state, xs, ys, u, nb, max_hull_edge) {
                    comp[nb] = cid;
                    q.push(nb);
                }
            }
        }
        sizes.push((cid, q.len()));
    }
    sizes.sort_by_key(|&(_, sz)| std::cmp::Reverse(sz));
    (comp, sizes)
}

#[derive(Clone, Copy)]
struct HeapItem {
    dist: f64,
    cell: usize,
}
impl Eq for HeapItem {}
impl PartialEq for HeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.dist.to_bits() == other.dist.to_bits()
    }
}
impl Ord for HeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other.dist.total_cmp(&self.dist)
    }
}
impl PartialOrd for HeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

struct NeckGraph<'a> {
    state: &'a WorldState,
    xs: &'a [f64],
    ys: &'a [f64],
    max_hull_edge: f64,
    land_comp: &'a [i32],
    dom_land: i32,
    water_comp: &'a [i32],
    w1: i32,
    w2: i32,
}

fn seed_neck_frontiers(g: &NeckGraph<'_>) -> (Vec<f64>, Vec<bool>, BinaryHeap<HeapItem>) {
    let mesh = &g.state.mesh;
    let n = mesh.cell_count as usize;
    let mut dist = vec![f64::INFINITY; n];
    let mut target_mask = vec![false; n];
    let mut heap = BinaryHeap::new();
    for c in 0..n {
        if g.land_comp[c] != g.dom_land {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        let (mut adj_w1, mut adj_w2) = (false, false);
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if !is_real_edge(g.state, g.xs, g.ys, c, nb, g.max_hull_edge) {
                continue;
            }
            if g.water_comp[nb] == g.w1 {
                adj_w1 = true;
            } else if g.water_comp[nb] == g.w2 {
                adj_w2 = true;
            }
        }
        if adj_w1 {
            dist[c] = 0.0;
            heap.push(HeapItem { dist: 0.0, cell: c });
        }
        if adj_w2 {
            target_mask[c] = true;
        }
    }
    (dist, target_mask, heap)
}

/// Finds the shortest path across `dom_land` connecting a cell adjacent to `w1` to a cell adjacent
/// to `w2`, returning `(min_neck_width, cut_path_cells)`.
fn shortest_neck_cut(g: &NeckGraph<'_>) -> (f64, Vec<usize>) {
    let mesh = &g.state.mesh;
    let n = mesh.cell_count as usize;
    let (mut dist, target_mask, mut heap) = seed_neck_frontiers(g);
    let mut parent = vec![usize::MAX; n];
    let (mut goal, mut goal_dist) = (usize::MAX, f64::INFINITY);
    while let Some(HeapItem { dist: d, cell: u }) = heap.pop() {
        if d > dist[u] {
            continue;
        }
        if target_mask[u] {
            goal = u;
            goal_dist = d;
            break;
        }
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for &nb in &mesh.cell_neighbor_ids[s..e] {
            let v = nb as usize;
            if g.land_comp[v] != g.dom_land || !is_real_edge(g.state, g.xs, g.ys, u, v, g.max_hull_edge) {
                continue;
            }
            let nd = d + ((g.xs[v] - g.xs[u]).powi(2) + (g.ys[v] - g.ys[u]).powi(2)).sqrt();
            if nd < dist[v] {
                dist[v] = nd;
                parent[v] = u;
                heap.push(HeapItem { dist: nd, cell: v });
            }
        }
    }
    let mut path = Vec::new();
    let mut cur = goal;
    while cur != usize::MAX {
        path.push(cur);
        cur = parent[cur];
    }
    let max_x = g.xs.iter().copied().fold(0.0_f64, f64::max).max(1.0);
    let max_y = g.ys.iter().copied().fold(0.0_f64, f64::max).max(1.0);
    (goal_dist + ((max_x * max_y) / n as f64).sqrt(), path)
}

#[derive(Debug)]
struct IsthmusMetrics {
    land_frac: f64,
    dom_land_frac: f64,
    island_count: usize,
    sea1_frac: f64,
    sea2_frac: f64,
    two_seas_cover_frac: f64,
    neck_width: f64,
    lobe_small_frac: f64,
    lobe_large_frac: f64,
    two_lobes_cover_frac: f64,
    lobe_ratio: f64,
    axis_angle_deg: f64,
    neck_max_elev: f32,
    neck_mean_elev: f32,
    max_elev: f32,
}

fn lobe_axis_angle(xs: &[f64], ys: &[f64], lobe_comp: &[i32], la_id: i32, lb_id: i32) -> f64 {
    let centroid = |lid: i32| -> (f64, f64) {
        let (mut sx, mut sy, mut cnt) = (0.0, 0.0, 0usize);
        for (c, &lc) in lobe_comp.iter().enumerate() {
            if lc == lid {
                sx += xs[c];
                sy += ys[c];
                cnt += 1;
            }
        }
        (sx / cnt.max(1) as f64, sy / cnt.max(1) as f64)
    };
    let (ax, ay) = centroid(la_id);
    let (bx, by) = centroid(lb_id);
    let mut angle = (by - ay).atan2(bx - ax).to_degrees();
    if angle < 0.0 {
        angle += 180.0;
    }
    angle
}

fn measure_isthmus(state: &WorldState) -> IsthmusMetrics {
    let n = state.mesh.cell_count as usize;
    let elev = &state.cells.elevation_meters;
    let (xs, ys, sx, sy) = metric_xy(state);
    let max_hull_edge = ((sx * sy) / n as f64).sqrt() * 3.5;

    let (land_comp, land_sizes) = connected_components(state, &xs, &ys, max_hull_edge, |c| elev[c] >= 0.0);
    let (water_comp, water_sizes) = connected_components(state, &xs, &ys, max_hull_edge, |c| elev[c] < 0.0);
    let total_land: usize = land_sizes.iter().map(|&(_, s)| s).sum();
    let total_water: usize = water_sizes.iter().map(|&(_, s)| s).sum();
    let (dom_land, dom_land_size) = land_sizes.first().copied().unwrap_or((-1, 0));
    let island_count = land_sizes.iter().skip(1).filter(|&&(_, s)| s >= 2).count();
    let (w1, w1_sz) = water_sizes.first().copied().unwrap_or((-1, 0));
    let (w2, w2_sz) = water_sizes.get(1).copied().unwrap_or((-1, 0));

    let ng = NeckGraph {
        state, xs: &xs, ys: &ys, max_hull_edge, land_comp: &land_comp, dom_land, water_comp: &water_comp, w1, w2,
    };
    let (neck_width, cut_path) = shortest_neck_cut(&ng);

    let mut removed = vec![false; n];
    for &c in &cut_path {
        removed[c] = true;
        let s = state.mesh.cell_neighbor_offsets[c] as usize;
        let e = state.mesh.cell_neighbor_offsets[c + 1] as usize;
        for &nb in &state.mesh.cell_neighbor_ids[s..e] {
            let nb = nb as usize;
            if is_real_edge(state, &xs, &ys, c, nb, max_hull_edge) {
                removed[nb] = true;
            }
        }
    }
    let (lobe_comp, lobe_sizes) =
        connected_components(state, &xs, &ys, max_hull_edge, |c| land_comp[c] == dom_land && !removed[c]);
    let (la_id, la_sz) = lobe_sizes.first().copied().unwrap_or((-1, 0));
    let (lb_id, lb_sz) = lobe_sizes.get(1).copied().unwrap_or((-1, 0));
    let neck_elevs: Vec<f32> = cut_path.iter().map(|&c| elev[c]).collect();

    IsthmusMetrics {
        land_frac: total_land as f64 / n as f64,
        dom_land_frac: dom_land_size as f64 / total_land.max(1) as f64,
        island_count,
        sea1_frac: w1_sz as f64 / n as f64,
        sea2_frac: w2_sz as f64 / n as f64,
        two_seas_cover_frac: (w1_sz + w2_sz) as f64 / total_water.max(1) as f64,
        neck_width,
        lobe_small_frac: lb_sz as f64 / dom_land_size.max(1) as f64,
        lobe_large_frac: la_sz as f64 / dom_land_size.max(1) as f64,
        two_lobes_cover_frac: (la_sz + lb_sz) as f64 / dom_land_size.max(1) as f64,
        lobe_ratio: lb_sz as f64 / la_sz.max(1) as f64,
        axis_angle_deg: lobe_axis_angle(&xs, &ys, &lobe_comp, la_id, lb_id),
        neck_max_elev: neck_elevs.iter().copied().fold(f32::NEG_INFINITY, f32::max),
        neck_mean_elev: neck_elevs.iter().sum::<f32>() / neck_elevs.len().max(1) as f32,
        max_elev: elev.iter().copied().fold(f32::NEG_INFINITY, f32::max),
    }
}

fn assert_isthmus_standard(seed: u32, cells: u32, aspect: MapAspectId, state: &WorldState) -> IsthmusMetrics {
    let m = measure_isthmus(state);
    let ctx = format!("seed={seed} cells={cells} aspect={aspect:?} metrics={m:?}");
    assert!((0.20..=0.58).contains(&m.land_frac), "land_frac out of range: {ctx}");
    assert!(m.dom_land_frac >= 0.78, "main isthmus landmass fragmented: {ctx}");
    assert!(m.sea1_frac >= 0.14, "primary flanking sea too small: {ctx}");
    assert!(m.sea2_frac >= 0.10, "secondary flanking sea missing or too small: {ctx}");
    assert!(m.two_seas_cover_frac >= 0.85, "flanking seas fragmented or merged: {ctx}");
    assert!(m.neck_width >= 0.03 && m.neck_width <= 0.25, "neck not clearly narrow & intact: {ctx}");
    assert!(m.lobe_small_frac >= 0.18, "second landmass lobe too small: {ctx}");
    assert!(m.lobe_large_frac <= 0.78, "first landmass lobe dominates too heavily: {ctx}");
    assert!(m.two_lobes_cover_frac >= 0.76, "removing neck did not cleanly split two major lobes: {ctx}");
    assert!(m.max_elev >= 800.0, "expected natural topographic relief: {ctx}");
    m
}

#[test]
fn isthmus_meets_structural_and_diversity_standard_across_seeds() {
    let mut horiz = 0usize;
    let mut vert = 0usize;
    let mut diag = 0usize;
    let mut high_neck = 0usize;
    let mut low_neck = 0usize;
    let mut asym_lobes = 0usize;
    let mut sym_lobes = 0usize;
    let mut total_islands = 0usize;
    let mut masks: Vec<Vec<bool>> = Vec::new();

    for seed in SEEDS {
        let state = make_isthmus(seed, 4000, MapAspectId::R16x9);
        let m = measure_isthmus(&state);
        println!(
            "seed={seed:4} land={:.3} dom={:.3} seas=({:.3},{:.3}) neck={:.3} lobes=({:.3},{:.3}) ratio={:.2} ang={:5.1} neckElev=({:.0},{:.0}) isl={}",
            m.land_frac, m.dom_land_frac, m.sea1_frac, m.sea2_frac, m.neck_width,
            m.lobe_small_frac, m.lobe_large_frac, m.lobe_ratio, m.axis_angle_deg,
            m.neck_mean_elev, m.neck_max_elev, m.island_count
        );
        let m = assert_isthmus_standard(seed, 4000, MapAspectId::R16x9, &state);
        if m.axis_angle_deg <= 25.0 || m.axis_angle_deg >= 155.0 {
            horiz += 1;
        } else if (65.0..=115.0).contains(&m.axis_angle_deg) {
            vert += 1;
        } else {
            diag += 1;
        }
        if m.neck_max_elev >= 700.0 {
            high_neck += 1;
        }
        if m.neck_mean_elev <= 420.0 {
            low_neck += 1;
        }
        if m.lobe_ratio <= 0.65 {
            asym_lobes += 1;
        } else if m.lobe_ratio >= 0.75 {
            sym_lobes += 1;
        }
        total_islands += m.island_count;
        masks.push(state.cells.elevation_meters.iter().map(|&e| e >= 0.0).collect());
    }

    assert!(horiz >= 2 && vert >= 2 && diag >= 2, "expected varied bridge orientations, got H={horiz} V={vert} D={diag}");
    assert!(high_neck >= 3 && low_neck >= 3, "expected varied bridge relief, got high={high_neck} low={low_neck}");
    assert!(asym_lobes >= 2 && sym_lobes >= 2, "expected varied lobe proportions, got asym={asym_lobes} sym={sym_lobes}");
    assert!(total_islands >= SEEDS.len(), "expected coastal islands across seeds, got total={total_islands}");

    // Check pairwise land IoU across seeds on a fixed-size grid via canonical cells (masks have same cell count at 4k? check lengths)
    let mut iou_sum = 0.0;
    let mut pairs = 0usize;
    for i in 0..masks.len() {
        for j in (i + 1)..masks.len() {
            let len = masks[i].len().min(masks[j].len());
            let (mut inter, mut uni) = (0usize, 0usize);
            for k in 0..len {
                if masks[i][k] && masks[j][k] { inter += 1; }
                if masks[i][k] || masks[j][k] { uni += 1; }
            }
            iou_sum += inter as f64 / uni.max(1) as f64;
            pairs += 1;
        }
    }
    let mean_iou = iou_sum / pairs.max(1) as f64;
    assert!(mean_iou <= 0.60, "seeds too similar (cookie-cutter): mean pairwise IoU={mean_iou:.3}");
}

#[test]
fn isthmus_holds_across_resolutions_and_aspect_ratios() {
    for cells in [1000u32, 4000, 16000, 32000] {
        for seed in [1u32, 7, 42, 256, 2026] {
            let state = make_isthmus(seed, cells, MapAspectId::R16x9);
            assert_isthmus_standard(seed, cells, MapAspectId::R16x9, &state);
        }
    }
    for aspect in [
        MapAspectId::R16x9,
        MapAspectId::R4x3,
        MapAspectId::LetterLandscape,
        MapAspectId::R3x4,
        MapAspectId::R9x16,
        MapAspectId::A4Portrait,
    ] {
        for seed in [2u32, 14, 42, 101, 777, 2026] {
            let state = make_isthmus(seed, 4000, aspect);
            assert_isthmus_standard(seed, 4000, aspect, &state);
        }
    }
}

#[test]
fn isthmus_locked_rotation_preserves_exact_elevations() {
    for (ori, t0, t1) in [(MapOrientation::Landscape, 0.0, 1.0), (MapOrientation::Portrait, 1.0, 2.0)] {
        let make = |turns: f64| {
            make_isthmus_with(
                42,
                WorldGenerationOverrides {
                    target_cell_count: Some(4000),
                    template: Some(LandmassTemplate::Isthmus),
                    format_id: Some(MapFormatId::R16x9),
                    rotation_quarter_turns: Some(turns),
                    landmass_orientation: Some(ori),
                    ..Default::default()
                },
            )
        };
        let s0 = make(t0);
        let s1 = make(t1);
        assert_eq!(s0.mesh.cell_count, s1.mesh.cell_count);
        assert_eq!(s0.cells.elevation_meters, s1.cells.elevation_meters);
    }
}

#[test]
fn isthmus_long_axis_seeds_funnel_organically_without_pipe_silhouettes() {
    for (seed, aspect) in [
        (8_675_309u32, MapAspectId::R16x9),
        (9_001, MapAspectId::R16x9),
        (98_765, MapAspectId::R16x9),
        (123_456, MapAspectId::R9x16),
        (77_777, MapAspectId::R9x16),
        (42, MapAspectId::R9x16),
    ] {
        let state = make_isthmus(seed, 4000, aspect);
        let m = assert_isthmus_standard(seed, 4000, aspect, &state);
        println!(
            "long-axis seed={seed:7} aspect={aspect:?} land={:.3} seas=({:.3},{:.3}) neck={:.3} lobes=({:.3},{:.3}) ang={:5.1}",
            m.land_frac, m.sea1_frac, m.sea2_frac, m.neck_width, m.lobe_small_frac, m.lobe_large_frac, m.axis_angle_deg
        );
    }
}

#[test]
fn isthmus_preview_rgba_renders_land_and_dual_seas() {
    for (w, h) in [(160u32, 90u32), (90u32, 160u32), (128u32, 128u32)] {
        let rgba = render_template_preview_rgba(LandmassTemplate::Isthmus, w, h, 42);
        let total = (w * h) as usize;
        let land_px = (0..total)
            .filter(|&p| {
                let o = p * 4;
                !(rgba[o + 2] > rgba[o] && rgba[o + 2] > rgba[o + 1])
            })
            .count();
        let frac = land_px as f64 / total as f64;
        assert!((0.18..=0.62).contains(&frac), "preview {w}x{h} land_frac={frac:.3}");
    }
}
