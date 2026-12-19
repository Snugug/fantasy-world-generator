//! Which settlement each land cell takes its religion shares from: Dial's 4-bucket integer
//! Dijkstra over the land, with the nearest settlement for land it never reaches.

use crate::core::{MeshGraph, Settlement, WorldCells};

const INF: i32 = 0x3fff_ffff;

/// Dial's 4-bucket integer Dijkstra
struct OwnerFlood {
    dist: Vec<i32>,
    owner: Vec<i32>,
    b_cap: usize,
    buckets: [Vec<i32>; 4],
    b_len: [usize; 4],
    queued: i64,
}

impl OwnerFlood {
    fn new(n: usize) -> Self {
        let b_cap = n.max(256);
        OwnerFlood {
            dist: vec![INF; n],
            owner: vec![-1i32; n],
            b_cap,
            buckets: [vec![0; b_cap], vec![0; b_cap], vec![0; b_cap], vec![0; b_cap]],
            b_len: [0usize; 4],
            queued: 0,
        }
    }

    /// Queues the dry cell of every settlement at distance 0 (the first settlement on a cell owns it).
    fn seed_settlement_cells(&mut self, settlements: &[Settlement], cells: &WorldCells) {
        let n = self.dist.len();
        let (dist, owner, buckets, b_len) = (&mut self.dist, &mut self.owner, &mut self.buckets, &mut self.b_len);
        let elev_arr = &cells.elevation_meters;
        let wb_arr = &cells.waterbody_id;
        for (i, s) in settlements.iter().enumerate() {
            let c = s.cell_id as usize;
            if c >= n {
                continue;
            }
            if elev_arr[c] < 0.0 || wb_arr[c] != -1 {
                continue;
            }
            if dist[c] > 0 {
                dist[c] = 0;
                owner[c] = i as i32;
                buckets[0][b_len[0]] = c as i32;
                b_len[0] += 1;
                self.queued += 1;
            }
        }
    }

    /// Drains the buckets in distance order until no cell is queued.
    fn run(&mut self, cells: &WorldCells, mesh: &MeshGraph, s_polity: &[u16]) {
        let mut cur_dist: i32 = 0;
        while self.queued > 0 {
            let slot = (cur_dist & 3) as usize;
            let len = self.b_len[slot];
            if len == 0 {
                cur_dist += 1;
                continue;
            }
            self.b_len[slot] = 0;
            for bi in 0..len {
                let c = self.buckets[slot][bi] as usize;
                self.queued -= 1;
                if self.dist[c] < cur_dist {
                    continue;
                }
                self.relax_neighbors(cells, mesh, s_polity, c, cur_dist);
            }
            cur_dist += 1;
        }
    }

    /// Offers the owner of `c` to its dry neighbours: 2 a step inside the owner's polity, 3 outside.
    fn relax_neighbors(&mut self, cells: &WorldCells, mesh: &MeshGraph, s_polity: &[u16], c: usize, cur_dist: i32) {
        let (dist, owner, buckets, b_len, b_cap) =
            (&mut self.dist, &mut self.owner, &mut self.buckets, &mut self.b_len, self.b_cap);
        let elev_arr = &cells.elevation_meters;
        let wb_arr = &cells.waterbody_id;
        let pol_arr = &cells.polity_id;
        let offsets = &mesh.cell_neighbor_offsets;
        let nb_ids = &mesh.cell_neighbor_ids;
        let own_idx = owner[c];
        let own_pol = s_polity[own_idx as usize];
        let start = offsets[c] as usize;
        let end = offsets[c + 1] as usize;
        for i in start..end {
            let nb = nb_ids[i] as usize;
            if elev_arr[nb] < 0.0 || wb_arr[nb] != -1 {
                continue;
            }
            let nd = cur_dist + if pol_arr[nb] == own_pol { 2 } else { 3 };
            if nd < dist[nb] {
                dist[nb] = nd;
                owner[nb] = own_idx;
                let n_slot = (nd & 3) as usize;
                let n_pos = b_len[n_slot];
                if n_pos < b_cap {
                    buckets[n_slot][n_pos] = nb as i32;
                    b_len[n_slot] = n_pos + 1;
                    self.queued += 1;
                }
            }
        }
    }
}

/// The index of the settlement owning each cell reached over land from a settlement's cell (-1
/// for the rest).
pub(super) fn flood_settlement_owners(settlements: &[Settlement], cells: &WorldCells, mesh: &MeshGraph, s_polity: &[u16]) -> Vec<i32> {
    let mut flood = OwnerFlood::new(mesh.cell_count as usize);
    flood.seed_settlement_cells(settlements, cells);
    flood.run(cells, mesh, s_polity);
    flood.owner
}

/// The settlements' positions, for finding the one nearest a cell no settlement reached.
pub(super) struct SettlementPositions {
    s_lon: Vec<f64>,
    s_lat: Vec<f64>,
    cos_lat_sq: f64,
}

impl SettlementPositions {
    pub(super) fn new(settlements: &[Settlement]) -> Self {
        let s_count = settlements.len();
        let mut s_lon = vec![0f64; s_count];
        let mut s_lat = vec![0f64; s_count];
        let mut mean_lat = 0.0;
        for (i, s) in settlements.iter().enumerate() {
            s_lon[i] = s.lon;
            s_lat[i] = s.lat;
            mean_lat += s_lat[i];
        }
        mean_lat /= f64::max(1.0, s_count as f64);
        let rad_lat = (mean_lat * std::f64::consts::PI) / 180.0;
        let cos_lat = f64::max(0.2, 1.0 - (rad_lat * rad_lat) / 2.0 + (rad_lat * rad_lat * rad_lat * rad_lat) / 24.0);
        let cos_lat_sq = cos_lat * cos_lat;
        SettlementPositions { s_lon, s_lat, cos_lat_sq }
    }

    /// The index of the settlement nearest (`lon`, `lat`), or `own_idx` when none compares nearer.
    pub(super) fn nearest(&self, lon: f64, lat: f64, mut own_idx: i32) -> i32 {
        let (s_lon, s_lat, cos_lat_sq) = (&self.s_lon, &self.s_lat, self.cos_lat_sq);
        let mut best_dist = f64::INFINITY;
        for i in 0..s_lon.len() {
            let d_lon = lon - s_lon[i];
            let d_lat = lat - s_lat[i];
            let d2 = d_lon * d_lon * cos_lat_sq + d_lat * d_lat;
            if d2 < best_dist {
                best_dist = d2;
                own_idx = i as i32;
            }
        }
        own_idx
    }
}
