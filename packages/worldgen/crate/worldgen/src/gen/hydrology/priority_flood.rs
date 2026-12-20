//! Barnes (2014) Two-Queue Priority-Flood over the micro-relief working surface.

use super::fractal_displace_chain::clamp;
use super::major_basins_relief::MicroReliefFields;
use crate::core::{MeshGraph, WorldCells};
use crate::gen::min_heap::MinHeap;
use crate::gen::noise::Noise2D;

/// The interior sink a world with no ocean drains to: its cells and their common water surface.
pub(super) struct EndorheicSink {
    pub cells: Vec<usize>,
    pub surface: f64,
}

/// Priority-Flood state: the filled surface being built and the two queues that order the fill.
pub(super) struct PriorityFlood<'a> {
    mesh: &'a MeshGraph,
    relief: &'a MicroReliefFields,
    relief_noise: &'a Noise2D,
    pub filled: Vec<f64>,
    pub flood_parent: Vec<i32>,
    visited: Vec<u8>,
    open_heap: MinHeap,
    pit_queue: Vec<usize>,
    pit_head: usize,
    pit_tail: usize,
}

impl<'a> PriorityFlood<'a> {
    /// An unseeded flood over the mesh's `n` cells.
    pub(super) fn new(mesh: &'a MeshGraph, relief: &'a MicroReliefFields, relief_noise: &'a Noise2D, n: usize) -> Self {
        PriorityFlood {
            mesh,
            relief,
            relief_noise,
            filled: vec![0f64; n],
            flood_parent: vec![-1i32; n],
            visited: vec![0u8; n],
            open_heap: MinHeap::new(),
            pit_queue: vec![0usize; n],
            pit_head: 0,
            pit_tail: 0,
        }
    }

    /// Fixes cell `c` at `level` (plus its tie-breaker) and queues it as a place water leaves from.
    fn seed(&mut self, c: usize, level: f64) {
        let tie = self.relief.ties[c];
        self.filled[c] = level + tie;
        self.visited[c] = 1;
        self.open_heap.push(c as u32, self.filled[c]);
    }

    /// Seeds every ocean cell (and, on boundary-open templates, the map frame); returns how many
    /// ocean cells there were.
    pub(super) fn seed_ocean_and_open_frame(&mut self, cells: &WorldCells, boundary_open: bool) -> usize {
        let mut ocean_seed_count = 0;
        for c in 0..self.filled.len() {
            if cells.waterbody_id[c] == 0 {
                self.seed(c, self.relief.work_elev[c]);
                ocean_seed_count += 1;
            } else if boundary_open && self.mesh.cell_boundary_flags[c] == 1 {
                // Boundary-open templates (Mediterranean, OldWorld, etc.) drain off the map frame
                // instead of ponding against the 90-degree rectangular map border.
                self.seed(c, self.relief.work_elev[c]);
            }
        }
        ocean_seed_count
    }

    /// Seeds a world with no ocean from its map frame, and from an interior sink when the interior
    /// lies well below the frame.
    pub(super) fn seed_oceanless_world(&mut self) -> EndorheicSink {
        let work_elev = &self.relief.work_elev;
        let mut min_boundary_elev = f64::INFINITY;
        let mut min_interior_elev = f64::INFINITY;
        let mut min_interior_cell: i64 = -1;

        for c in 0..self.filled.len() {
            let w = work_elev[c];
            if self.mesh.cell_boundary_flags[c] == 1 {
                if w < min_boundary_elev {
                    min_boundary_elev = w;
                }
                self.seed(c, w);
            } else if w < min_interior_elev {
                min_interior_elev = w;
                min_interior_cell = c as i64;
            }
        }

        let mut sink = EndorheicSink { cells: Vec::new(), surface: 0.0 };
        if min_interior_cell >= 0 && min_interior_elev + 250.0 < min_boundary_elev {
            self.grow_endorheic_sink(min_interior_cell as usize, &mut sink);
            for &sc in &sink.cells {
                self.seed(sc, sink.surface);
            }
        }
        sink
    }

    /// Grows the interior sink outward from the lowest interior cell `mic`, lowest ground first.
    fn grow_endorheic_sink(&self, mic: usize, sink: &mut EndorheicSink) {
        let (mesh, work_elev) = (self.mesh, &self.relief.work_elev);
        let n = self.filled.len();
        let target_sink_count = clamp((n as f64 * 0.0085).round(), 6.0, 280.0) as usize;
        let mut sink_heap = MinHeap::new();
        let mut sink_seen = vec![0u8; n];
        sink_seen[mic] = 1;
        sink_heap.push(mic as u32, work_elev[mic]);

        while sink.cells.len() < target_sink_count && sink_heap.size() > 0 {
            let cur = sink_heap.pop().unwrap().0 as usize;
            if mesh.cell_boundary_flags[cur] == 1 {
                continue;
            }
            sink.cells.push(cur);
            if work_elev[cur] > sink.surface {
                sink.surface = work_elev[cur];
            }
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if sink_seen[nb] == 0 && mesh.cell_boundary_flags[nb] == 0 {
                    sink_seen[nb] = 1;
                    sink_heap.push(nb as u32, work_elev[nb]);
                }
            }
        }
    }

    /// Floods inward from the seeds until every reachable cell has a filled level and a parent.
    pub(super) fn run(&mut self) {
        let mut nb_buf = [0usize; 32];
        while self.pit_head < self.pit_tail || self.open_heap.size() > 0 {
            let c = if self.pit_head < self.pit_tail {
                let v = self.pit_queue[self.pit_head];
                self.pit_head += 1;
                v
            } else {
                self.open_heap.pop().unwrap().0 as usize
            };
            let nb_count = self.gather_unvisited_neighbors(c, &mut nb_buf);
            let work_elev = &self.relief.work_elev;
            for i in 1..nb_count {
                let v = nb_buf[i];
                let kv = work_elev[v];
                let mut j = i as i64 - 1;
                while j >= 0 && work_elev[nb_buf[j as usize]] > kv {
                    nb_buf[(j + 1) as usize] = nb_buf[j as usize];
                    j -= 1;
                }
                nb_buf[(j + 1) as usize] = v;
            }
            self.flood_neighbors(c, &nb_buf[..nb_count]);
        }
    }

    /// Collects `c`'s unvisited neighbours into `nb_buf`, flooding straight away any that do not
    /// fit; returns how many were collected.
    fn gather_unvisited_neighbors(&mut self, c: usize, nb_buf: &mut [usize; 32]) -> usize {
        let work_elev = &self.relief.work_elev;
        let h_cur = self.filled[c];
        let s = self.mesh.cell_neighbor_offsets[c] as usize;
        let e = self.mesh.cell_neighbor_offsets[c + 1] as usize;

        let mut nb_count = 0;
        for i in s..e {
            let nb = self.mesh.cell_neighbor_ids[i] as usize;
            if self.visited[nb] != 0 {
                continue;
            }
            if nb_count < nb_buf.len() {
                nb_buf[nb_count] = nb;
                nb_count += 1;
            } else {
                self.visited[nb] = 1;
                self.flood_parent[nb] = c as i32;
                if work_elev[nb] <= h_cur {
                    self.filled[nb] = h_cur + 1.5e-4;
                    self.pit_queue[self.pit_tail] = nb;
                    self.pit_tail += 1;
                } else {
                    self.filled[nb] = work_elev[nb];
                    self.open_heap.push(nb as u32, self.filled[nb]);
                }
            }
        }
        nb_count
    }

    /// Floods `c`'s neighbours (lowest first): ground at or below `c` is raised just above it and
    /// queued as a pit, higher ground keeps its level and joins the open heap.
    fn flood_neighbors(&mut self, c: usize, neighbors: &[usize]) {
        let relief = self.relief;
        let h_cur = self.filled[c];
        for &nb in neighbors {
            if self.visited[nb] != 0 {
                continue;
            }
            self.visited[nb] = 1;
            self.flood_parent[nb] = c as i32;
            let w_nb = relief.work_elev[nb];
            if w_nb <= h_cur {
                let eps_step = 1.2e-4 + 6e-5 * (self.relief_noise.noise_2d(relief.norm_x[nb] as f64 * 6.3, relief.norm_y[nb] as f64 * 6.3) + 1.0);
                self.filled[nb] = h_cur + eps_step;
                self.pit_queue[self.pit_tail] = nb;
                self.pit_tail += 1;
            } else {
                self.filled[nb] = w_nb;
                self.open_heap.push(nb as u32, w_nb);
            }
        }
    }
}
