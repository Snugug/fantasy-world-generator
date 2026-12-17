//! The angles at which delta distributaries leave a bifurcation.
//!
//! Measured delta bifurcations open at a characteristic full angle between the two child channels:
//! 70.4° ± 2.6° (95 % CI) over 197 bifurcations on 10 field deltas, and 68.3° ± 8.7° on an
//! experimental delta (Coffey & Shaw 2017, GRL 44:11427), close to the 72° (2π/5) of incipient
//! tributary junctions fed by Laplacian flow (Devauchelle et al. 2012, PNAS 109:20832). The children
//! leave on either side of the parent channel's axis, and the downstream ends of the branches
//! bend back toward one another, which the distributary tracer's steering toward the coast does.
//!
//! How the opening is shared between the children follows from the parent's momentum: the flow
//! entering the fork carries no momentum across its own axis, so the children's transverse momentum
//! fluxes cancel, `Σ Qᵢ sin θᵢ = 0` (θ measured from the parent axis), and the branch carrying
//! more discharge leaves closer to the parent's axis. Delta forks commonly share their discharge
//! unequally (Edmonds & Slingerland 2008, WRR 44:W09426), so the two angles usually differ.

use super::delta_fan::angle_diff;

/// Full opening angle between the two children of a delta bifurcation (radians): the mean over
/// field deltas of Coffey & Shaw (2017). Neighbouring children of a rarer three-way split (Head
/// of Passes) are each separated by it too.
pub const DELTA_BIFURCATION_ANGLE: f64 = 70.4 * std::f64::consts::PI / 180.0;

/// Initial headings of the children of a fork whose parent channel heads along `parent_heading`.
/// `children` gives each child's target direction and discharge; children are placed across the
/// opening in the order of their targets around the parent axis, neighbours
/// [`DELTA_BIFURCATION_ANGLE`] apart, and the whole opening is turned so their transverse momentum
/// fluxes cancel. Returned in `children` order.
pub fn fork_headings(parent_heading: f64, children: &[(f64, f64)]) -> Vec<f64> {
    let n = children.len();
    if n < 2 {
        return children.iter().map(|_| parent_heading).collect();
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| angle_diff(children[a].0, parent_heading).total_cmp(&angle_diff(children[b].0, parent_heading)));
    let mut offsets = vec![0.0; n];
    for (rank, &c) in order.iter().enumerate() {
        offsets[c] = (rank as f64 - 0.5 * (n - 1) as f64) * DELTA_BIFURCATION_ANGLE;
    }
    let (sin_q, cos_q) = children
        .iter()
        .zip(&offsets)
        .fold((0.0, 0.0), |(s, c), (&(_, q), &off)| (s + q * off.sin(), c + q * off.cos()));
    let turn = (-sin_q).atan2(cos_q.max(1e-9));
    offsets.iter().map(|off| parent_heading + turn + off).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn children_open_at_the_measured_angle_on_either_side_of_the_parent() {
        let h = fork_headings(1.0, &[(1.4, 45.0), (0.7, 55.0)]);
        assert!((angle_diff(h[0], h[1]) - DELTA_BIFURCATION_ANGLE).abs() < 1e-9);
        assert!(angle_diff(h[0], 1.0) > 0.0 && angle_diff(h[1], 1.0) < 0.0);
    }

    #[test]
    fn the_larger_branch_turns_less_and_transverse_momentum_cancels() {
        let kids = [(-0.9, 30.0), (-0.2, 70.0)];
        let h = fork_headings(0.0, &kids);
        assert!(h[1].abs() < h[0].abs());
        let transverse: f64 = kids.iter().zip(&h).map(|(&(_, q), &a)| q * a.sin()).sum();
        assert!(transverse.abs() < 1e-9);
    }

    #[test]
    fn targets_on_one_side_still_split_around_the_parent_axis() {
        let h = fork_headings(3.38, &[(2.35, 45.0), (2.92, 55.0)]);
        assert!(angle_diff(h[1], 3.38) > 0.0, "the branch whose target lies further left leaves to the left");
        assert!(angle_diff(h[0], 3.38) < 0.0);
    }
}
