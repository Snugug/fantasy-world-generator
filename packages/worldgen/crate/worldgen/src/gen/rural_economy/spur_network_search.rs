//! Bounded Dijkstra over dry land cells from a rural site to the nearest road/settlement/trunk-spur
//! cell (part of the port of packages/generator/src/rural-economy/push-rural-route.ts).

use super::push_rural_route::SpurRouter;
use crate::gen::road_graph::river_crossing_index::EdgeHydroCost;
use std::f64::consts::PI;

impl SpurRouter<'_> {
    /// Searches outward from `start_cell` and returns the first network cell reached, if any lies
    /// within `max_spur_hops`. Leaves the search tree in `parent_arr` for `trace_chain_from_network`.
    pub(super) fn search_network(&mut self, start_cell: u32) -> Option<u32> {
        self.search_gen += 1;
        self.heap.clear();
        let sc = start_cell as usize;
        self.seen_arr[sc] = self.search_gen;
        self.dist_arr[sc] = 0.0;
        self.parent_arr[sc] = -1;
        self.hops_arr[sc] = 0;
        self.heap.push(start_cell as u32, 0.0);

        while self.heap.size() > 0 {
            let d_u = self.heap.peek_key();
            let u = self.heap.pop_id() as usize;
            if d_u > self.dist_arr[u] + 1e-12 {
                continue;
            }
            if u != sc && self.network_coord_by_cell.contains_key(&(u as u32)) {
                return Some(u as u32);
            }
            let h_u = self.hops_arr[u];
            if h_u >= self.max_spur_hops {
                continue;
            }
            self.relax_neighbors(u, d_u, h_u);
        }
        None
    }

    /// Relaxes every dry, lake-free, waterfall-free edge out of `u`.
    fn relax_neighbors(&mut self, u: usize, d_u: f64, h_u: u8) {
        let state = self.state;
        let (mesh, cells) = (&state.mesh, &state.cells);
        let u_lon = mesh.cell_lon[u] as f64;
        let u_lat = mesh.cell_lat[u] as f64;
        let u_elev = cells.elevation_meters[u] as f64;
        let cos_lat = f64::max(0.2, f64::cos((u_lat * PI) / 180.0));
        let s_off = mesh.cell_neighbor_offsets[u] as usize;
        let e_off = mesh.cell_neighbor_offsets[u + 1] as usize;
        for k in s_off..e_off {
            let v = mesh.cell_neighbor_ids[k] as usize;
            let v_elev = cells.elevation_meters[v] as f64;
            if v_elev < 0.0 || cells.waterbody_id[v] != -1 {
                continue;
            }
            let v_lon = mesh.cell_lon[v] as f64;
            let v_lat = mesh.cell_lat[v] as f64;
            if self.lake_idx.point_in_any_lake(v_lon, v_lat)
                || self.lake_idx.segment_crosses_any_lake([u_lon, u_lat], [v_lon, v_lat])
            {
                continue;
            }
            let dx = (v_lon - u_lon) * cos_lat;
            let dy = v_lat - u_lat;
            let step_dist = crate::math::len2(dx, dy);
            let climb = (v_elev - u_elev).abs();
            let hydro = self.river_idx.edge_hydro_cost_cached(state, u, v, k);
            if hydro.near_waterfall {
                continue;
            }
            let river_pen = river_penalty(&hydro, cells.runoff_flux[v] as f64);
            let step_cost = step_dist * (1.0 + climb / 260.0 + river_pen);
            let nd = d_u + step_cost;

            if self.seen_arr[v] != self.search_gen || nd < self.dist_arr[v] {
                self.seen_arr[v] = self.search_gen;
                self.dist_arr[v] = nd;
                self.parent_arr[v] = u as i32;
                self.hops_arr[v] = h_u + 1;
                self.heap.push(v as u32, nd);
            }
        }
    }

    /// Trace goalCell -> ... -> startCell (from settlement/road OUTWARD to the rural site!)
    pub(super) fn trace_chain_from_network(&self, goal: u32, start_cell: u32) -> Vec<u32> {
        let mut cell_chain_from_network: Vec<u32> = Vec::new();
        let mut cur = goal as i64;
        while cur >= 0 {
            cell_chain_from_network.push(cur as u32);
            if cur == start_cell as i64 {
                break;
            }
            cur = self.parent_arr[cur as usize] as i64;
        }
        cell_chain_from_network
    }
}

/// The extra cost factor of stepping across river channels, or along a strong stream.
fn river_penalty(hydro: &EdgeHydroCost, v_runoff_flux: f64) -> f64 {
    if hydro.channel_count > 0 {
        let wide = if hydro.max_width_m > 300.0 { 16.0 } else if hydro.max_width_m >= 25.0 { 6.5 } else { 3.0 };
        wide * hydro.channel_count as f64
    } else if v_runoff_flux >= 14.0 {
        0.55
    } else {
        0.0
    }
}
