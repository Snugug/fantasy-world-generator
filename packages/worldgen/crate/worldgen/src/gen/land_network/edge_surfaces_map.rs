//! Half-edge-mirrored road surface map (`EdgeSurfaces`) extracted from `edge_surfaces.rs`.

use super::edge_surfaces::RoadSurface;
use crate::gen::road_graph::RoadEdgeKey;
use std::ops::Deref;
use std::rc::Rc;
use std::collections::BTreeMap;

fn surface_code(s: RoadSurface) -> u8 {
    match s {
        RoadSurface::Trail => 1,
        RoadSurface::UnpavedRoad => 2,
        RoadSurface::PavedRoad => 3,
    }
}

fn surface_of_code(c: u8) -> Option<RoadSurface> {
    match c {
        1 => Some(RoadSurface::Trail),
        2 => Some(RoadSurface::UnpavedRoad),
        3 => Some(RoadSurface::PavedRoad),
        _ => None,
    }
}

/// A network's road surfaces by edge key (a JS `Map` subclass), also kept by mesh half-edge.
/// Reads go through `Deref` to the map (insertion order = the TS Map's); writes through
/// `set` / `delete` / `clear`, which keep the half-edge mirror.
#[derive(Clone, Debug)]
pub struct EdgeSurfaces {
    map: BTreeMap<RoadEdgeKey, RoadSurface>,
    by_half_edge: Vec<u8>,
    offsets: Rc<[u32]>,
    ids: Rc<[u32]>,
    cell_count: usize,
    counts: [u32; 4],
}

impl Deref for EdgeSurfaces {
    type Target = BTreeMap<RoadEdgeKey, RoadSurface>;
    fn deref(&self) -> &Self::Target {
        &self.map
    }
}

impl EdgeSurfaces {
    pub fn new(mesh: &crate::core::MeshGraph) -> Self {
        EdgeSurfaces {
            map: BTreeMap::new(),
            by_half_edge: vec![0; mesh.cell_neighbor_ids.len()],
            offsets: Rc::from(&mesh.cell_neighbor_offsets[..]),
            ids: Rc::from(&mesh.cell_neighbor_ids[..]),
            cell_count: mesh.cell_count as usize,
            counts: [0; 4],
        }
    }

    fn mirror(&mut self, key: RoadEdgeKey, code: u8) {
        let (u, v) = key;
        if !(u < self.cell_count && v < self.cell_count) {
            return;
        }
        for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
            if self.ids[i] as usize == v {
                self.by_half_edge[i] = code;
            }
        }
        for i in self.offsets[v] as usize..self.offsets[v + 1] as usize {
            if self.ids[i] as usize == u {
                self.by_half_edge[i] = code;
            }
        }
    }

    pub fn set(&mut self, key: RoadEdgeKey, surface: RoadSurface) {
        let code = surface_code(surface);
        if let Some(prev) = self.map.insert(key, surface) {
            self.counts[surface_code(prev) as usize] -= 1;
        }
        self.counts[code as usize] += 1;
        self.mirror(key, code);
    }

    #[inline]
    pub fn has_surface(&self, surface: RoadSurface) -> bool {
        self.counts[surface_code(surface) as usize] > 0
    }

    pub fn has(&self, key: &RoadEdgeKey) -> bool {
        self.map.contains_key(key)
    }

    /// `get(key)` by value. When the key's cells are mesh neighbours the half-edge mirror (kept
    /// equal to the map by `set` / `delete` / `clear`) answers without hashing.
    #[inline]
    pub fn surface_of_key(&self, key: &RoadEdgeKey) -> Option<RoadSurface> {
        let (u, v) = *key;
        if u < v && v < self.cell_count {
            for i in self.offsets[u] as usize..self.offsets[u + 1] as usize {
                if self.ids[i] as usize == v {
                    return surface_of_code(self.by_half_edge[i]);
                }
            }
        }
        self.map.get(key).copied()
    }

    /// The surface of the edge that half-edge `i` (from `u` to its neighbour `v`) lies on.
    pub fn of_step(&self, u: usize, v: usize, i: usize) -> Option<RoadSurface> {
        if self.ids.get(i).map(|&x| x as usize) != Some(v) || i < self.offsets[u] as usize || i >= self.offsets[u + 1] as usize {
            return self.map.get(&crate::gen::road_graph::road_edge_key(u, v)).copied();
        }
        surface_of_code(self.by_half_edge[i])
    }
}
