//! Port of packages/generator/src/hydrology/extract-contour-polygons.ts.

use super::fractal_displace_chain::{clamp, fractal_displace_chain, is_on_map_boundary};
use crate::core::{MeshGraph, WorldCells, WorldMeta, PIN_ELEVATION};
use crate::gen::spline::{sample_centripetal_catmull_rom, Point2D};
use fmg_js::max;
use rustc_hash::{FxHashMap, FxHashSet};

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
    let v_stride: u64 = max(134_217_728.0, mesh.vertex_count as f64 + 16.0) as u64;
    let cell_count = mesh.cell_count as usize;
    let inside_flags: Vec<u8> = (0..cell_count).map(|c| u8::from(is_inside(c))).collect();

    // Parallel chunked boundary-edge extraction (<=32 chunk Vecs instead of 32k per-cell Vecs).
    let scan_chunk = |range: std::ops::Range<usize>| -> Vec<(u32, u32)> {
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
    };
    let per_cell_edges: Vec<Vec<(u32, u32)>> = vec![scan_chunk(0..cell_count)];

    let mut next_vertex: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut start_edges: Vec<(u32, u32)> = Vec::new();
    for edges in per_cell_edges {
        for (va, vb) in edges {
            next_vertex.entry(va).or_default().push(vb);
            start_edges.push((va, vb));
        }
    }

    let mut used: FxHashSet<u64> = FxHashSet::default();
    let mut raw_rings: Vec<Vec<u32>> = Vec::new();

    for &(s_a, s_b) in &start_edges {
        let first_key = s_a as u64 * v_stride + s_b as u64;
        if used.contains(&first_key) {
            continue;
        }

        let mut ring_ids: Vec<u32> = vec![s_a, s_b];
        used.insert(first_key);
        let mut curr = s_b;
        let mut guard = 0u64;

        while curr != s_a && {
            let g = guard;
            guard += 1;
            g < mesh.vertex_count as u64 + 5
        } {
            let Some(candidates) = next_vertex.get(&curr) else { break };
            let mut nxt: Option<u32> = None;
            for &cand in candidates {
                if !used.contains(&(curr as u64 * v_stride + cand as u64)) {
                    nxt = Some(cand);
                    break;
                }
            }
            let Some(nxt) = nxt else { break };
            used.insert(curr as u64 * v_stride + nxt as u64);
            ring_ids.push(nxt);
            curr = nxt;
        }

        if ring_ids.len() < 4 || curr != s_a {
            continue;
        }
        ring_ids.pop();
        raw_rings.push(ring_ids);
    }

    let smooth_ring = |unique_ids: Vec<u32>| -> Option<Vec<[f64; 2]>> {
        let m = unique_ids.len();
        let mut raw_pts: Vec<Point2D> = Vec::with_capacity(m);
        let mut on_bound: Vec<bool> = Vec::with_capacity(m);

        for &vid in &unique_ids {
            let x = clamp(mesh.vertex_lon[vid as usize] as f64, min_lon, max_lon);
            let y = clamp(mesh.vertex_lat[vid as usize] as f64, min_lat, max_lat);
            raw_pts.push([x, y]);
            on_bound.push(is_on_map_boundary(x, y, min_lon, min_lat, max_lon, max_lat, eps_lon, eps_lat));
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
            let displaced = fractal_displace_chain(&raw_pts, true, contour_seed, min_lon, min_lat, max_lon, max_lat);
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
            return None;
        }

        if !has_interior_edge {
            let mut closed_box: Vec<[f64; 2]> = raw_pts;
            closed_box.push(closed_box[0]);
            return Some(closed_box);
        }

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
                let displaced = fractal_displace_chain(&run_chain, false, contour_seed, min_lon, min_lat, max_lon, max_lat);
                let curved = sample_centripetal_catmull_rom(&displaced, 2.0, false);
                for k in 0..curved.len().saturating_sub(1) {
                    if k == 0 {
                        out_pts.push(run_chain[0]);
                    } else {
                        out_pts.push([clamp(curved[k][0], min_lon, max_lon), clamp(curved[k][1], min_lat, max_lat)]);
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
    };

    let rings: Vec<Vec<[f64; 2]>> = raw_rings.into_iter().filter_map(smooth_ring).collect();

    rings
}

pub fn flood_fill_ocean(mesh: &MeshGraph, cells: &mut WorldCells) {
    let n = mesh.cell_count as usize;
    let mut queue: Vec<usize> = Vec::new();

    for c in 0..n {
        if mesh.cell_boundary_flags[c] == 1 && (cells.elevation_meters[c] as f64) < 0.0 {
            cells.waterbody_id[c] = 0;
            queue.push(c);
        }
    }

    if queue.is_empty() {
        let mut visited = vec![0u8; n];
        let mut largest_comp: Vec<usize> = Vec::new();
        for c in 0..n {
            if (cells.elevation_meters[c] as f64) < 0.0 && visited[c] == 0 {
                let mut comp: Vec<usize> = Vec::new();
                let mut bfs = vec![c];
                visited[c] = 1;
                let mut head = 0;
                while head < bfs.len() {
                    let cur = bfs[head];
                    head += 1;
                    comp.push(cur);
                    let s = mesh.cell_neighbor_offsets[cur] as usize;
                    let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                    for i in s..e {
                        let nb = mesh.cell_neighbor_ids[i] as usize;
                        if (cells.elevation_meters[nb] as f64) < 0.0 && visited[nb] == 0 {
                            visited[nb] = 1;
                            bfs.push(nb);
                        }
                    }
                }
                if comp.len() > largest_comp.len() {
                    largest_comp = comp;
                }
            }
        }
        for c in largest_comp {
            cells.waterbody_id[c] = 0;
            queue.push(c);
        }
    } else {
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if (cells.elevation_meters[nb] as f64) < 0.0 && cells.waterbody_id[nb] != 0 {
                    cells.waterbody_id[nb] = 0;
                    queue.push(nb);
                }
            }
        }
    }

    for c in 0..n {
        if (cells.elevation_meters[c] as f64) < 0.0
            && cells.waterbody_id[c] != 0
            && (cells.pinned_mask[c] & PIN_ELEVATION) == 0
        {
            cells.elevation_meters[c] = max(2.0, 6.0 + cells.elevation_meters[c] as f64 * 0.004) as f32;
        }
    }
}
