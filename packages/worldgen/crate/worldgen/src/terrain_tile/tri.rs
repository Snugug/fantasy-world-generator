//! Loaded Delaunay triangle barycentric walker for terrain tile rasterization.

use crate::gen::triangulation::NONE;

use super::cache::TerrainTileCache;

pub(crate) struct LoadedTri {
    pub valid: bool,
    pub idx: i32,
    pub a: usize,
    pub b: usize,
    pub c: usize,
    pub ax: f64,
    pub ay: f64,
    pub v0x: f64,
    pub v0y: f64,
    pub v1x: f64,
    pub v1y: f64,
    pub inv_den: f64,
    pub pa: f64,
    pub pb: f64,
    pub pc: f64,
    pub ta: f64,
    pub tb: f64,
    pub tc: f64,
}

impl LoadedTri {
    pub fn empty() -> Self {
        Self {
            valid: false, idx: -1, a: 0, b: 0, c: 0, ax: 0.0, ay: 0.0,
            v0x: 0.0, v0y: 0.0, v1x: 0.0, v1y: 0.0, inv_den: 0.0,
            pa: 0.0, pb: 0.0, pc: 0.0, ta: 0.0, tb: 0.0, tc: 0.0,
        }
    }

    #[inline]
    pub fn load(&mut self, cache: &TerrainTileCache, tri_idx: i32) {
        self.idx = tri_idx;
        let e0 = tri_idx as usize * 3;
        let a = cache.delaunay.triangles[e0] as usize;
        let b = cache.delaunay.triangles[e0 + 1] as usize;
        let c = cache.delaunay.triangles[e0 + 2] as usize;
        self.a = a;
        self.b = b;
        self.c = c;
        let ax = cache.pts[a * 2];
        let ay = cache.pts[a * 2 + 1];
        let v0x = cache.pts[b * 2] - ax;
        let v0y = cache.pts[b * 2 + 1] - ay;
        let v1x = cache.pts[c * 2] - ax;
        let v1y = cache.pts[c * 2 + 1] - ay;
        let den = v0x * v1y - v1x * v0y;
        self.ax = ax;
        self.ay = ay;
        self.v0x = v0x;
        self.v0y = v0y;
        self.v1x = v1x;
        self.v1y = v1y;
        if den.abs() <= 1e-18 {
            self.valid = false;
            self.inv_den = 0.0;
        } else {
            self.valid = true;
            self.inv_den = 1.0 / den;
            self.pa = cache.precip[a] as f64;
            self.pb = cache.precip[b] as f64;
            self.pc = cache.precip[c] as f64;
            self.ta = cache.temp[a] as f64;
            self.tb = cache.temp[b] as f64;
            self.tc = cache.temp[c] as f64;
        }
    }

    #[inline]
    pub fn try_walk(
        &mut self,
        cache: &TerrainTileCache,
        start_tri: i32,
        max_steps: usize,
        lon: f64,
        lat: f64,
    ) -> Option<(f64, f64, f64)> {
        let halfedges = &cache.delaunay.halfedges;
        let mut t = start_tri;
        let mut prev = -1i32;
        for _ in 0..max_steps {
            if t != self.idx {
                self.load(cache, t);
            }
            if !self.valid {
                return None;
            }
            let v2x = lon - self.ax;
            let v2y = lat - self.ay;
            let wb = (v2x * self.v1y - self.v1x * v2y) * self.inv_den;
            let wc = (self.v0x * v2y - v2x * self.v0y) * self.inv_den;
            let wa = 1.0 - wb - wc;
            if wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6 {
                return Some((wa, wb, wc));
            }
            let e0 = t as usize * 3;
            let mut best_coord = 0.0;
            let mut best_he = -1i32;
            for &(coord, he_idx) in &[(wa, e0 + 1), (wb, e0 + 2), (wc, e0)] {
                if coord < best_coord {
                    let opp = halfedges[he_idx];
                    if opp != NONE && (opp / 3) as i32 != prev {
                        best_coord = coord;
                        best_he = opp as i32;
                    }
                }
            }
            if best_he < 0 {
                if wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3 {
                    return Some((wa, wb, wc));
                }
                return None;
            }
            prev = t;
            t = best_he / 3;
        }
        None
    }
}
