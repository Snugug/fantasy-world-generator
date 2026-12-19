//! Port of packages/generator/src/tectonics/extract-tectonic-boundaries.ts.
//!
//! `TectonicHeightmapTarget` is always the `HeightmapGenerator`, which Rust uses directly.

use super::build_warp_grid::{clamp, sample_grid, InternalPlate, WarpGrid};
use crate::core::{MeshGraph, TectonicBoundary, TectonicBoundaryKind};
use crate::gen::min_heap::MinHeap;
use crate::gen::spline::{chaikin_smooth_open, Point2D};
use fmg_js::jsb::Typed;

use rustc_hash::FxHashMap;

#[derive(Clone, Copy, Debug)]
pub struct PlatePartition {
    pub best_idx: usize,
    pub best_dist: f64,
    pub second_dist: f64,
}

pub fn eval_plate_partition(x: f64, y: f64, plates: &[InternalPlate], warp: &WarpGrid) -> PlatePartition {
    let wx = x + sample_grid(&warp.dx, warp, x, y);
    let wy = y + sample_grid(&warp.dy, warp, x, y);

    let mut best_idx = 0;
    let mut best_dist = f64::INFINITY;
    let mut second_dist = f64::INFINITY;

    for (p, plate) in plates.iter().enumerate() {
        let mut p_dist = f64::INFINITY;
        for sd in &plate.seeds {
            let d = crate::math::len2(wx - sd.x, wy - sd.y) / sd.weight;
            if d < p_dist {
                p_dist = d;
            }
        }
        if p_dist < best_dist {
            second_dist = best_dist;
            best_dist = p_dist;
            best_idx = p;
        } else if p_dist < second_dist {
            second_dist = p_dist;
        }
    }
    PlatePartition { best_idx, best_dist, second_dist }
}

/// `{ dist, intensity }` of `propagateBoundaryField` (both `Float32Array`).
#[derive(Clone, Debug)]
pub struct BoundaryField {
    pub dist: Vec<f32>,
    pub intensity: Vec<f32>,
}

pub fn propagate_boundary_field(
    mesh: &MeshGraph,
    cell_x: &[f32],
    cell_y: &[f32],
    seed_cells: &[usize],
    seed_intensity: &[f64],
    max_dist: f64,
    allowed_mask: Option<&[u8]>,
) -> BoundaryField {
    let n = mesh.cell_count as usize;
    let mut dist = vec![(max_dist + 1.0) as f32; n];
    let mut intensity = vec![0f32; n];

    if seed_cells.is_empty() {
        return BoundaryField { dist, intensity };
    }

    let mut heap = MinHeap::new();
    for (i, &c) in seed_cells.iter().enumerate() {
        let inten = seed_intensity[i];
        if let Some(m) = allowed_mask {
            if m[c] == 0 {
                continue;
            }
        }
        if dist[c] as f64 > 0.0 || inten > intensity[c] as f64 {
            dist[c] = 0.0;
            intensity[c] = f64::max(intensity[c] as f64, inten) as f32;
            heap.push(c as u32, 0.0);
        }
    }

    while heap.size() > 0 {
        let popped_key = heap.peek_key();
        let u = heap.pop_id() as usize;
        let du = dist[u] as f64;
        if popped_key > du + 1e-6 || du >= max_dist {
            continue;
        }
        let ux = cell_x[u] as f64;
        let uy = cell_y[u] as f64;
        let inten_u = intensity[u];
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let v = mesh.cell_neighbor_ids[i] as usize;
            if let Some(m) = allowed_mask {
                if m[v] == 0 {
                    continue;
                }
            }
            let step = crate::math::len2(cell_x[v] as f64 - ux, cell_y[v] as f64 - uy);
            let nd = du + step;
            if nd < dist[v] as f64 && nd <= max_dist {
                dist[v] = nd as f32;
                intensity[v] = inten_u;
                heap.push(v as u32, nd);
            }
        }
    }

    BoundaryField { dist, intensity }
}

#[derive(Clone, Copy, Debug)]
pub struct BoundaryEdgeSeg {
    pub va: u32,
    pub vb: u32,
    pub plate_a_id: u32,
    pub plate_b_id: u32,
    pub kind: TectonicBoundaryKind,
    pub intensity: f64,
    pub overriding_plate_id: Option<u32>,
}

struct Group {
    plate_a_id: u32,
    plate_b_id: u32,
    kind: TectonicBoundaryKind,
    overriding_plate_id: Option<u32>,
    segs: Vec<BoundaryEdgeSeg>,
}

/// Groups the boundary edges by plate pair, kind and overriding plate; returns the groups and
/// their keys in first-seen order.
fn group_edge_segs(edge_segs: &[BoundaryEdgeSeg]) -> (FxHashMap<String, Group>, Vec<String>) {
    let mut groups: FxHashMap<String, Group> = FxHashMap::default();
    let mut keys: Vec<String> = Vec::new();

    for seg in edge_segs {
        let a = f64::min(seg.plate_a_id as f64, seg.plate_b_id as f64) as u32;
        let b = f64::max(seg.plate_a_id as f64, seg.plate_b_id as f64) as u32;
        let key = format!("{}:{}:{}:{}", a, b, seg.kind.as_str(), seg.overriding_plate_id.unwrap_or(0));
        let grp = groups.entry(key.clone()).or_insert_with(|| {
            keys.push(key);
            Group { plate_a_id: a, plate_b_id: b, kind: seg.kind, overriding_plate_id: seg.overriding_plate_id, segs: Vec::new() }
        });
        grp.segs.push(*seg);
    }
    (groups, keys)
}

/// A voronoi vertex's edges in a group: the vertex at the other end and the edge's index in the group.
type VertexEdges = FxHashMap<u32, Vec<(u32, usize)>>;

/// The edges at each vertex of a group, and the vertices to start chains from: ends and
/// junctions first, then the vertices of closed loops, each in vertex order.
fn chain_starts(grp: &Group) -> (VertexEdges, Vec<u32>) {
    let mut adj: FxHashMap<u32, Vec<(u32, usize)>> = FxHashMap::default();
    let mut vertices: Vec<u32> = Vec::new();
    for (i, seg) in grp.segs.iter().enumerate() {
        adj.entry(seg.va)
            .or_insert_with(|| {
                vertices.push(seg.va);
                Vec::new()
            })
            .push((seg.vb, i));
        adj.entry(seg.vb)
            .or_insert_with(|| {
                vertices.push(seg.vb);
                Vec::new()
            })
            .push((seg.va, i));
    }

    vertices.sort_unstable();
    let mut ordered_starts: Vec<u32> = vertices.iter().copied().filter(|v| adj[v].len() != 2).collect();
    ordered_starts.extend(vertices.iter().copied().filter(|v| adj[v].len() == 2));
    (adj, ordered_starts)
}

/// Follows unused edges from `start_v` along `first_edge` until a junction, an end or a used
/// edge; returns the chain's vertices, the sum of its edges' intensities and its edge count.
fn trace_chain(grp: &Group, adj: &VertexEdges, used_seg: &mut [u8], start_v: u32, first_edge: (u32, usize)) -> (Vec<u32>, f64, f64) {
    let mut chain_verts: Vec<u32> = vec![start_v];
    let mut inten_sum = 0.0;
    let mut seg_count = 0.0;
    let mut next_edge: Option<(u32, usize)> = Some(first_edge);

    while let Some(ne) = next_edge {
        if used_seg[ne.1] != 0 {
            break;
        }
        used_seg[ne.1] = 1;
        inten_sum += grp.segs[ne.1].intensity;
        seg_count += 1.0;
        let cur = ne.0;
        chain_verts.push(cur);

        match adj.get(&cur) {
            Some(next_list) if next_list.len() <= 2 => {
                next_edge = next_list.iter().copied().find(|e| used_seg[e.1] == 0);
            }
            _ => break,
        }
    }
    (chain_verts, inten_sum, seg_count)
}

/// The chain's vertices as a lon/lat polyline (smoothed once when it has 4 points or more), flattened.
fn chain_coordinates(mesh: &MeshGraph, chain_verts: &[u32]) -> Vec<f32> {
    let raw_pts: Vec<Point2D> =
        chain_verts.iter().map(|&v| [mesh.vertex_lon[v as usize] as f64, mesh.vertex_lat[v as usize] as f64]).collect();
    let smoothed = if raw_pts.len() >= 4 { chaikin_smooth_open(&raw_pts, 1) } else { raw_pts };
    let mut coords = vec![0f32; smoothed.len() * 2];
    for (i, p) in smoothed.iter().enumerate() {
        coords[i * 2] = p[0] as f32;
        coords[i * 2 + 1] = p[1] as f32;
    }
    coords
}

pub fn extract_tectonic_boundaries(mesh: &MeshGraph, edge_segs: &[BoundaryEdgeSeg]) -> Vec<TectonicBoundary> {
    if edge_segs.is_empty() {
        return Vec::new();
    }

    let (groups, keys) = group_edge_segs(edge_segs);

    let mut out: Vec<TectonicBoundary> = Vec::new();
    let mut sorted_keys = keys;
    sorted_keys.sort();

    for key in &sorted_keys {
        let grp = &groups[key];
        let (adj, ordered_starts) = chain_starts(grp);
        let mut used_seg = vec![0u8; grp.segs.len()];

        for &start_v in &ordered_starts {
            let inc = &adj[&start_v];
            for &first_edge in inc {
                if used_seg[first_edge.1] != 0 {
                    continue;
                }

                let (chain_verts, inten_sum, seg_count) = trace_chain(grp, &adj, &mut used_seg, start_v, first_edge);

                if chain_verts.len() < 3 {
                    continue;
                }

                let coords = chain_coordinates(mesh, &chain_verts);

                out.push(TectonicBoundary {
                    id: out.len() as u32 + 1,
                    plate_a_id: grp.plate_a_id,
                    plate_b_id: grp.plate_b_id,
                    kind: grp.kind,
                    intensity: clamp(inten_sum / f64::max(1.0, seg_count), 0.1, 1.0),
                    overriding_plate_id: grp.overriding_plate_id,
                    coordinates: Typed(coords),
                });
            }
        }
    }

    out
}

pub fn find_shared_voronoi_vertices(mesh: &MeshGraph, a: usize, b: usize) -> Option<[u32; 2]> {
    let s_a = mesh.cell_vertex_offsets[a] as usize;
    let e_a = mesh.cell_vertex_offsets[a + 1] as usize;
    let s_b = mesh.cell_vertex_offsets[b] as usize;
    let e_b = mesh.cell_vertex_offsets[b + 1] as usize;
    let mut v0: i64 = -1;
    for i in s_a..e_a {
        let va = mesh.cell_vertex_ids[i];
        for j in s_b..e_b {
            if mesh.cell_vertex_ids[j] == va {
                if v0 < 0 {
                    v0 = va as i64;
                } else if va as i64 != v0 {
                    return Some([v0 as u32, va]);
                }
            }
        }
    }
    None
}
