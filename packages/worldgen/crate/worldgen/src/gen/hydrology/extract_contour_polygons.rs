//! Implements `extract_contour_polygons` for hydrology.

use super::fractal_displace_chain::{clamp, fractal_displace_chain, is_on_map_boundary};
use crate::core::{MeshGraph, WorldMeta};
use crate::gen::spline::{sample_centripetal_catmull_rom, Point2D};

/// `extractContourPolygons(state, isInside, contourSeed)` (`state` given as its `meta` and `mesh`).
pub fn extract_contour_polygons(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    is_inside: impl Fn(usize) -> bool + Sync,
    contour_seed: u32,
) -> Vec<Vec<[f64; 2]>> {
    let b = &meta.bounds;
    let (min_lon, min_lat, max_lon, max_lat) = (b.min_lon, b.min_lat, b.max_lon, b.max_lat);
    let eps_lon = (max_lon - min_lon) * 1e-4;
    let eps_lat = (max_lat - min_lat) * 1e-4;
    let v_stride: u64 = f64::max(134_217_728.0, mesh.vertex_count as f64 + 16.0) as u64;
    let cell_count = mesh.cell_count as usize;
    let inside_flags: Vec<u8> = (0..cell_count).map(|c| u8::from(is_inside(c))).collect();

    let boundary_edges = scan_boundary_edges(mesh, &inside_flags, v_stride, 0..cell_count);
    let raw_rings = chain_boundary_rings(mesh, &boundary_edges);

    let smoother = RingSmoother { mesh, min_lon, min_lat, max_lon, max_lat, eps_lon, eps_lat, contour_seed };
    let rings: Vec<Vec<[f64; 2]>> = raw_rings.into_iter().filter_map(|ids| smoother.smooth_ring(ids)).collect();

    rings
}

/// The directed edges of the inside cells in `range` that no inside neighbour shares.
fn scan_boundary_edges(
    mesh: &MeshGraph,
    inside_flags: &[u8],
    v_stride: u64,
    range: std::ops::Range<usize>,
) -> Vec<(u32, u32)> {
    let mut out = Vec::new();
    let mut stack_edges = [0u64; 64];
    let mut spill: Vec<u64> = Vec::new();
    for c in range {
        if inside_flags[c] == 0 {
            continue;
        }
        let v_start = mesh.cell_vertex_offsets[c] as usize;
        let v_end = mesh.cell_vertex_offsets[c + 1] as usize;
        let v_count = v_end - v_start;
        if v_count < 3 {
            continue;
        }
        let stack_len = gather_inside_neighbor_edges(mesh, inside_flags, v_stride, c, &mut stack_edges, &mut spill);
        let nb_edges: &[u64] = if spill.is_empty() { &stack_edges[..stack_len] } else { &spill };
        for k in 0..v_count {
            let va = mesh.cell_vertex_ids[v_start + k];
            let vb = mesh.cell_vertex_ids[v_start + ((k + 1) % v_count)];
            let (a, b) = (va as u64, vb as u64);
            let undirected = if a < b { a * v_stride + b } else { b * v_stride + a };
            if !nb_edges.contains(&undirected) {
                out.push((va, vb));
            }
        }
    }
    out
}

/// Gathers the undirected edge keys of every inside neighbour of cell `c` into `stack_edges`
/// (returning how many), or all of them into `spill` once the stack buffer is full.
fn gather_inside_neighbor_edges(
    mesh: &MeshGraph,
    inside_flags: &[u8],
    v_stride: u64,
    c: usize,
    stack_edges: &mut [u64; 64],
    spill: &mut Vec<u64>,
) -> usize {
    let mut stack_len = 0usize;
    spill.clear();
    let n_start = mesh.cell_neighbor_offsets[c] as usize;
    let n_end = mesh.cell_neighbor_offsets[c + 1] as usize;
    for ni in n_start..n_end {
        let nb = mesh.cell_neighbor_ids[ni] as usize;
        if inside_flags[nb] == 0 {
            continue;
        }
        let nv_s = mesh.cell_vertex_offsets[nb] as usize;
        let nv_e = mesh.cell_vertex_offsets[nb + 1] as usize;
        let nv_count = nv_e - nv_s;
        for k in 0..nv_count {
            let a = mesh.cell_vertex_ids[nv_s + k] as u64;
            let b = mesh.cell_vertex_ids[nv_s + ((k + 1) % nv_count)] as u64;
            let key = if a < b { a * v_stride + b } else { b * v_stride + a };
            if spill.is_empty() && stack_len < stack_edges.len() {
                stack_edges[stack_len] = key;
                stack_len += 1;
            } else {
                if spill.is_empty() {
                    spill.extend_from_slice(&stack_edges[..stack_len]);
                }
                spill.push(key);
            }
        }
    }
    stack_len
}

/// The directed boundary edges grouped by their start vertex: vertex `v` leads to
/// `targets[offsets[v]..offsets[v + 1]]`, in the order the edges were found, each with whether a
/// ring has walked it.
struct OutgoingEdges {
    offsets: Vec<u32>,
    targets: Vec<u32>,
    used: Vec<bool>,
}

impl OutgoingEdges {
    fn new(vertex_count: usize, edges: &[(u32, u32)]) -> Self {
        let mut offsets = vec![0u32; vertex_count + 1];
        for &(va, _) in edges {
            offsets[va as usize + 1] += 1;
        }
        for v in 1..offsets.len() {
            offsets[v] += offsets[v - 1];
        }
        let mut cursor = offsets[..vertex_count].to_vec();
        let mut targets = vec![0u32; edges.len()];
        for &(va, vb) in edges {
            targets[cursor[va as usize] as usize] = vb;
            cursor[va as usize] += 1;
        }
        OutgoingEdges { offsets, targets, used: vec![false; edges.len()] }
    }

    fn slots(&self, v: u32) -> std::ops::Range<usize> {
        self.offsets[v as usize] as usize..self.offsets[v as usize + 1] as usize
    }

    /// Whether the edge `from -> to` has been walked.
    fn is_used(&self, from: u32, to: u32) -> bool {
        self.slots(from).any(|s| self.targets[s] == to && self.used[s])
    }

    /// Marks the edge `from -> to` walked.
    fn mark_used(&mut self, from: u32, to: u32) {
        for s in self.slots(from) {
            if self.targets[s] == to {
                self.used[s] = true;
            }
        }
    }

    /// The first unwalked edge out of `from`, in the order the edges were found.
    fn first_unused(&self, from: u32) -> Option<u32> {
        self.slots(from).find(|&s| !self.used[s]).map(|s| self.targets[s])
    }
}

/// Chains the boundary edges into closed rings of vertex ids (first vertex not repeated).
fn chain_boundary_rings(mesh: &MeshGraph, edges: &[(u32, u32)]) -> Vec<Vec<u32>> {
    let mut outgoing = OutgoingEdges::new(mesh.vertex_count as usize, edges);
    let mut raw_rings: Vec<Vec<u32>> = Vec::new();

    for &(s_a, s_b) in edges {
        if outgoing.is_used(s_a, s_b) {
            continue;
        }

        let mut ring_ids: Vec<u32> = vec![s_a, s_b];
        outgoing.mark_used(s_a, s_b);
        let mut curr = s_b;
        let mut guard = 0u64;

        while curr != s_a && {
            let g = guard;
            guard += 1;
            g < mesh.vertex_count as u64 + 5
        } {
            let Some(nxt) = outgoing.first_unused(curr) else { break };
            outgoing.mark_used(curr, nxt);
            ring_ids.push(nxt);
            curr = nxt;
        }

        if ring_ids.len() < 4 || curr != s_a {
            continue;
        }
        ring_ids.pop();
        raw_rings.push(ring_ids);
    }
    raw_rings
}

/// Turns a ring of mesh vertex ids into a smooth closed polygon inside the map bounds.
struct RingSmoother<'a> {
    mesh: &'a MeshGraph,
    min_lon: f64,
    min_lat: f64,
    max_lon: f64,
    max_lat: f64,
    eps_lon: f64,
    eps_lat: f64,
    contour_seed: u32,
}

impl RingSmoother<'_> {
    /// The smoothed closed polygon for `unique_ids`; stretches along the map edge stay straight.
    fn smooth_ring(&self, unique_ids: Vec<u32>) -> Option<Vec<[f64; 2]>> {
        let (min_lon, min_lat, max_lon, max_lat) = (self.min_lon, self.min_lat, self.max_lon, self.max_lat);
        let m = unique_ids.len();
        let mut raw_pts: Vec<Point2D> = Vec::with_capacity(m);
        let mut on_bound: Vec<bool> = Vec::with_capacity(m);

        for &vid in &unique_ids {
            let x = clamp(self.mesh.vertex_lon[vid as usize] as f64, min_lon, max_lon);
            let y = clamp(self.mesh.vertex_lat[vid as usize] as f64, min_lat, max_lat);
            raw_pts.push([x, y]);
            on_bound.push(is_on_map_boundary(x, y, [min_lon, min_lat, max_lon, max_lat], [self.eps_lon, self.eps_lat]));
        }

        let mut is_bound_edge: Vec<bool> = Vec::with_capacity(m);
        let mut has_bound_edge = false;
        let mut has_interior_edge = false;
        for i in 0..m {
            let b_edge = on_bound[i] && on_bound[(i + 1) % m];
            is_bound_edge.push(b_edge);
            if b_edge {
                has_bound_edge = true;
            } else {
                has_interior_edge = true;
            }
        }

        if !has_bound_edge {
            return self.smooth_interior_ring(&raw_pts);
        }

        if !has_interior_edge {
            let mut closed_box: Vec<[f64; 2]> = raw_pts;
            closed_box.push(closed_box[0]);
            return Some(closed_box);
        }

        self.smooth_interior_runs(&raw_pts, &is_bound_edge)
    }

    /// Smooths a ring that never runs along the map edge.
    fn smooth_interior_ring(&self, raw_pts: &[Point2D]) -> Option<Vec<[f64; 2]>> {
        let (min_lon, min_lat, max_lon, max_lat) = (self.min_lon, self.min_lat, self.max_lon, self.max_lat);
        let displaced = fractal_displace_chain(raw_pts, true, self.contour_seed, min_lon, min_lat, max_lon, max_lat);
        let mut curved = sample_centripetal_catmull_rom(&displaced, 2.0, true);
        let cl = curved.len();
        for p in curved.iter_mut().take(cl.saturating_sub(1)) {
            p[0] = clamp(p[0], min_lon, max_lon);
            p[1] = clamp(p[1], min_lat, max_lat);
        }
        if cl >= 4 {
            curved[cl - 1] = curved[0];
            return Some(curved);
        }
        None
    }

    /// Smooths the runs of a ring that leave the map edge, keeping its map-edge runs straight.
    fn smooth_interior_runs(&self, raw_pts: &[Point2D], is_bound_edge: &[bool]) -> Option<Vec<[f64; 2]>> {
        let (min_lon, min_lat, max_lon, max_lat) = (self.min_lon, self.min_lat, self.max_lon, self.max_lat);
        let m = raw_pts.len();
        let mut start_idx = 0;
        for i in 0..m {
            let prev_edge = is_bound_edge[(i + m - 1) % m];
            let cur_edge = is_bound_edge[i];
            if prev_edge != cur_edge {
                start_idx = i;
                break;
            }
        }

        let mut out_pts: Vec<Point2D> = Vec::new();
        let mut offset = 0;
        while offset < m {
            let edge_idx = (start_idx + offset) % m;
            let run_is_boundary = is_bound_edge[edge_idx];
            let mut run_chain: Vec<Point2D> = vec![raw_pts[edge_idx]];
            while offset < m && is_bound_edge[(start_idx + offset) % m] == run_is_boundary {
                let next_v = (start_idx + offset + 1) % m;
                run_chain.push(raw_pts[next_v]);
                offset += 1;
            }

            if run_is_boundary {
                for p in &run_chain[..run_chain.len() - 1] {
                    out_pts.push(*p);
                }
            } else {
                let displaced = fractal_displace_chain(&run_chain, false, self.contour_seed, min_lon, min_lat, max_lon, max_lat);
                let curved = sample_centripetal_catmull_rom(&displaced, 2.0, false);
                for (k, c) in curved.iter().enumerate().take(curved.len().saturating_sub(1)) {
                    if k == 0 {
                        out_pts.push(run_chain[0]);
                    } else {
                        out_pts.push([clamp(c[0], min_lon, max_lon), clamp(c[1], min_lat, max_lat)]);
                    }
                }
            }
        }

        if out_pts.len() >= 3 {
            out_pts.push(out_pts[0]);
            Some(out_pts)
        } else {
            None
        }
    }
}

/// The coastline polygons of `state`: the contour around its cells that are not water. They are
/// a function of the world's seed, mesh and waterbody ids alone, so a snapshot rebuilds them.
pub fn landmass_polygons(state: &crate::core::WorldState) -> Vec<Vec<[f64; 2]>> {
    let hydro_seed = crate::core::derive_seed(state.meta.world_seed as f64, "stage:hydrology");
    let wb = &state.cells.waterbody_id;
    extract_contour_polygons(&state.meta, &state.mesh, |id| wb[id] != 0, crate::core::derive_seed(hydro_seed as f64, "landmass"))
}
