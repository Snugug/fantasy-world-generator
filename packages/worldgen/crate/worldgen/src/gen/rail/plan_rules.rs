//! The rules a line is held to before it is laid, and the straight cell lines the planner tries.

use crate::core::geo::haversine_meters;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::RailLinks;
use crate::gen::rail::rules::RAIL_PLAN_RULES;
use crate::gen::voronoi_geom::find_nearest_cell;
use crate::math::dot;

impl<'a> Plan<'a> {
    /// Empty when the line's own train runs through each station between its ends, else why not.
    pub fn runs_through(&self, path: &[u32]) -> String {
        let g = &self.world.rail_graph;
        let mut prev_st: Option<usize> = None;
        for (i, &c) in path.iter().enumerate() {
            if !self.world.settlement_cells.contains(&c) {
                continue;
            }
            if let Some(at) = prev_st {
                if at > 0 && at + 1 < path.len() {
                    let in_first = path[at - 1];
                    let out_first = path[at + 1];
                    let back = self.world.dir_of(path[at], in_first);
                    let on = self.world.dir_of(path[at], out_first);
                    let s_in = g.side_of(path[at], in_first);
                    let s_out = g.side_of(path[at], out_first);
                    if (s_in != 0 && s_out != 0 && s_in == s_out) || dot(back, on) > 0.0 {
                        return format!("turns back on itself at {}", self.world.settlement_by_cell[&path[at]].name);
                    }
                }
            }
            prev_st = Some(i);
        }
        String::new()
    }

    /// Empty when every rule holds for `path`, else why not. Crowding and side-by-side track are
    /// read only where asked for, and never in the second pass.
    pub fn rules_hold(&mut self, path: &[u32], crowding_in: bool, side_by_side_in: bool) -> String {
        let second_pass = self.crowding.rings_are_no_journey;
        self.corridor.stops_short = None;
        self.corridor.far_apart = None;
        let back = self.runs_through(path);
        if !back.is_empty() {
            return back;
        }
        if self.ring_closed_by(path) < RAIL_PLAN_RULES.min_ring_km * 1000.0 {
            return "closes a short ring".to_string();
        }
        // The checks below read the same links (none of them lays track or changes them), made once when first asked for.
        let mut links: Option<RailLinks> = None;
        if side_by_side_in && !second_pass {
            let l = self.links_for(&mut links, path);
            if !self.side_by_side_ok(path, l) {
                return self.corridor.neighbours_why.clone();
            }
        }
        if crowding_in && !second_pass {
            let l = self.links_for(&mut links, path);
            if !self.density_ok(path, l) {
                return self.corridor.neighbours_why.clone();
            }
        }
        let l = self.links_for(&mut links, path);
        if !self.through_running_ok(path, None, Some(l)) {
            return self.corridor.neighbours_why.clone();
        }
        String::new()
    }

    /// The network's links with `path`'s stretches, made on first use and kept in `kept`.
    fn links_for<'k>(&self, kept: &'k mut Option<RailLinks>, path: &[u32]) -> &'k RailLinks {
        kept.get_or_insert_with(|| self.world.links_with_path(path))
    }

    /// The cells the straight line from cell a to cell b crosses, in order (None if they are not a
    /// chain of neighbours); kept in `memo.raster`.
    pub fn raster_line(&mut self, a: u32, b: u32) -> Option<Vec<u32>> {
        let key = a as u64 * self.args.state.mesh.cell_count as u64 + b as u64;
        if let Some(line) = self.args.memo.raster.get(&key) {
            return line.clone();
        }
        let line = self.raster_line_of(a, b);
        self.args.memo.raster.insert(key, line.clone());
        line
    }

    fn raster_line_of(&self, a: u32, b: u32) -> Option<Vec<u32>> {
        let mesh = &self.args.state.mesh;
        let [lon_a, lat_a] = self.lon_lat_of(a);
        let [lon_b, lat_b] = self.lon_lat_of(b);
        let km = haversine_meters(lon_a, lat_a, lon_b, lat_b, self.world.r) / 1000.0;
        let n = f64::max(8.0, ((km / self.calls.cell_km) * 24.0).ceil());
        let mut out: Vec<u32> = vec![a];
        let mut i = 1.0;
        while i <= n {
            let t = i / n;
            let last = out[out.len() - 1];
            let c = if i == n {
                b
            } else {
                find_nearest_cell(mesh, lon_a + (lon_b - lon_a) * t, lat_a + (lat_b - lat_a) * t, last as f64) as u32
            };
            i += 1.0;
            if c == last {
                continue;
            }
            if !self.world.is_neighbour(last, c) {
                return None;
            }
            // Drop any grazing corner cell when the previous and next cells are already direct neighbors.
            if out.len() >= 2 && self.world.is_neighbour(out[out.len() - 2], c) {
                out.pop();
            }
            out.push(c);
        }
        if out[out.len() - 1] == b { Some(out) } else { None }
    }
}
