//! Connected-component orchard and vineyard parcel clustering for seamless perimeter fencing.

use super::belt_context::PeriUrbanBelt;
use super::orchard_canopies::OrchardCluster;
use crate::core::SettlementScaleBand;
use crate::gen::city::cadastral_fields::{inset_convex_poly, polygon_stats};
use std::collections::VecDeque;

impl PeriUrbanBelt<'_, '_> {
    /// The best unclaimed cell near `anchor_ang` to start an orchard cluster from.
    fn best_orchard_seed(&self, anchor_ang: f64) -> Option<usize> {
        let ext = self.extraction.cell_idx;
        let mut best_seed: Option<usize> = None;
        let mut best_score = f64::NEG_INFINITY;
        for (i, c) in self.clipped_cells.iter().enumerate() {
            if i as i64 == ext
                || self.industrial_cell_roles[i].is_some()
                || c.squeezed_between_rails
                || c.orchard_cluster.is_some()
                || c.seed.ring_frac >= 0.60
                || c.stats.area < 3200.0
            {
                continue;
            }
            let ad = Self::ang_diff(c.ang, anchor_ang);
            if ad > 0.75 {
                continue;
            }
            let score = (0.75 - ad) * 3.0 + (1.0 - c.seed.ring_frac) * 0.8 + f64::min(1.0, c.stats.area / 14_000.0);
            if score > best_score {
                best_score = score;
                best_seed = Some(i);
            }
        }
        best_seed
    }

    /// Grows a cluster of up to `max_cells` abutting cells outward from the best cell near `anchor_ang`.
    fn grow_orchard_cluster(&mut self, label: OrchardCluster, anchor_ang: f64, max_cells: u32) {
        let ext = self.extraction.cell_idx;
        let Some(best_seed) = self.best_orchard_seed(anchor_ang) else { return };

        let mut queue: VecDeque<usize> = VecDeque::new();
        queue.push_back(best_seed);
        self.clipped_cells[best_seed].orchard_cluster = Some(label);
        let mut count = 1;
        while count < max_cells {
            let Some(cur_idx) = queue.pop_front() else { break };
            // Find directly abutting neighbors not separated by any road, river, or rail
            let mut candidates: Vec<(usize, f64)> = Vec::new();
            {
                let cur = &self.clipped_cells[cur_idx];
                for (j, nb) in self.clipped_cells.iter().enumerate() {
                    if j as i64 == ext
                        || self.industrial_cell_roles[j].is_some()
                        || nb.squeezed_between_rails
                        || nb.orchard_cluster.is_some()
                        || nb.seed.ring_frac >= 0.68
                        || nb.stats.area < 2200.0
                        || Self::ang_diff(nb.ang, anchor_ang) > 0.62
                    {
                        continue;
                    }
                    if self.raw_polys_abut(
                        &cur.raw_clipped,
                        &nb.raw_clipped,
                        cur.stats.cx,
                        cur.stats.cy,
                        nb.stats.cx,
                        nb.stats.cy,
                    ) {
                        candidates.push((j, -Self::ang_diff(nb.ang, anchor_ang) - nb.seed.ring_frac * 0.5));
                    }
                }
            }
            candidates.sort_by(|&a, &b| b.1.total_cmp(&a.1));
            let mut k = 0;
            while k < candidates.len() && count < max_cells {
                let idx = candidates[k].0;
                self.clipped_cells[idx].orchard_cluster = Some(label);
                queue.push_back(idx);
                count += 1;
                k += 1;
            }
        }
    }

    /// Forms contiguous orchard/vineyard clusters across abutting parcels and records each
    /// cluster's member cell indices for exterior-only perimeter fencing.
    pub fn cluster_orchard_parcels(&mut self) {
        if self.orchard_ok && !self.clipped_cells.is_empty() {
            let max_a = if self.scale_band == SettlementScaleBand::Metropolis { 6 } else { 5 };
            self.grow_orchard_cluster(OrchardCluster::A, self.orchards.sector_a, max_a);
            self.grow_orchard_cluster(OrchardCluster::B, self.orchards.sector_b, 4);

            // Re-inset contiguous orchard/vineyard cells with a seamless 0.35 m seam (no dividing windbreaks!)
            for c in &mut self.clipped_cells {
                if c.orchard_cluster.is_none() {
                    continue;
                }
                let seamless = inset_convex_poly(&c.raw_clipped, 0.35);
                if seamless.len() >= 3 {
                    c.stats = polygon_stats(&seamless);
                    c.poly = seamless;
                }
            }
        }
        // Collect final contiguous orchard/vineyard polygons per cluster for exterior-only fencing
        self.orchards.cluster_a_cells =
            (0..self.clipped_cells.len()).filter(|&i| self.clipped_cells[i].orchard_cluster == Some(OrchardCluster::A)).collect();
        self.orchards.cluster_b_cells =
            (0..self.clipped_cells.len()).filter(|&i| self.clipped_cells[i].orchard_cluster == Some(OrchardCluster::B)).collect();
    }
}
