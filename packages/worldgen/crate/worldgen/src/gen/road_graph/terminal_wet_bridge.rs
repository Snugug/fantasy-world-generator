//! Terminal wet settlement anchor bridge/approach handler (`Bech`, `Rzhayshlukho` class)
//! so land routes terminating on river/estuary settlement anchors cross bank-to-bank cleanly
//! instead of stopping dead on the opposite bank.

use super::river_bridge_probes::{deflect_out_of_water, push_pt_dedup, snap_perpendicular_crossing};
use super::river_crossing_index::{RiverCrossingIndex, RiverWaterHit};
use super::route_bridge_cleanup::smooth_deflected_bank_run;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_terminal_wet_run(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dense: &[Point2D],
    wet_hits: &[Option<RiverWaterHit>],
    run_start: usize,
    run_end: usize,
    run_len_m: f64,
    max_w: f64,
    min_bridge_w: f64,
    m_per_deg: f64,
    clean: &mut Vec<Point2D>,
) {
    let at_start = run_start == 0;
    let dry_ref_opt = if at_start {
        dense.get(run_end + 1).copied()
    } else {
        dense.get(run_start - 1).copied()
    };
    if at_start {
        push_pt_dedup(clean, dense[0]);
    }
    if let Some(dry_ref) = dry_ref_opt {
        let is_long_term = run_len_m > (max_w * 2.5).max(260.0);
        if is_long_term {
            let mut cur_ref = dry_ref;
            let mut deflected: Vec<Point2D> = Vec::new();
            let range: Vec<usize> = if at_start {
                (run_start + 1..=run_end).rev().collect()
            } else {
                (run_start..run_end).collect()
            };
            for k in range {
                let h = wet_hits[k].unwrap();
                if let Some(moved) =
                    deflect_out_of_water(state, idx, dense[k], h.axis_pt, h.tangent, h.width_m, cur_ref, m_per_deg, false)
                {
                    deflected.push(moved);
                    cur_ref = moved;
                }
            }
            if at_start {
                deflected.reverse();
            }
            smooth_deflected_bank_run(state, idx, &mut deflected, min_bridge_w);
            for pt in deflected {
                push_pt_dedup(clean, pt);
            }
        } else {
            let mid_idx = (run_start + run_end) / 2;
            let mh = wet_hits[mid_idx].unwrap();
            let (a_ref, b_ref) = if at_start { (dense[0], dry_ref) } else { (dry_ref, dense[run_end]) };
            if let Some((b0, b1, _)) =
                snap_perpendicular_crossing(state, idx, a_ref, dense[mid_idx], b_ref, mh.tangent, max_w, m_per_deg)
            {
                push_pt_dedup(clean, if at_start { b1 } else { b0 });
            }
        }
    }
    if !at_start {
        push_pt_dedup(clean, dense[run_end]);
    }
}
