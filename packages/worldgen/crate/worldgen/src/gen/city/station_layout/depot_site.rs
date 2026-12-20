//! Freight depot site placement at the end of a branch (plan rules 9c–9d): river bridge spans,
//! depot ground checks, and final `DepotPlan` assembly.

use super::depot_branch::{BranchStart, BranchStraight, DepotApproach};
use super::station_layout::{diverge_pts, DepotPlan};

/// A depot's frame and connections on ground found free, in station coordinates.
struct DepotSite {
    /// Across the depot, towards the sidings.
    n: [f64; 2],
    /// The depot neck `J`.
    jj: [f64; 2],
    /// The S off the branch onto the depot's neck.
    s_pts: Vec<[f64; 2]>,
    /// The connection closing the run-round loop.
    lp: Vec<[f64; 2]>,
}

impl<'p, 's, 'a> DepotApproach<'p, 's, 'a> {
    /// The depot with its neck `shift` metres short of the target.
    pub(super) fn depot_at_shift(&self, bs: &BranchStart, straight: &BranchStraight, shift: f64) -> Option<DepotPlan> {
        if straight.straight_len - shift < self.m.min_straight {
            return None;
        }
        let bridge = self.bridge_on_straight(straight, shift)?;
        let t0 = straight.at(-shift);
        for &dep_side in &[1.0, -1.0] {
            if let Some(site) = self.depot_site(straight.hd, t0, dep_side) {
                return Some(self.depot_plan(bs, straight, shift, bridge, site));
            }
        }
        None
    }

    /// The straight's bridge, if any: dry up to the loop's outer turnout, or over one river on a bridge that ends short of it.
    fn bridge_on_straight(&self, straight: &BranchStraight, shift: f64) -> Option<Vec<[[f64; 2]; 2]>> {
        let straight_len = straight.straight_len;
        let loop_s = self.m.loop_s;
        let q_end = ((straight_len - shift + loop_s) / straight.step_s).floor();
        let mut span: Option<[f64; 2]> = None;
        let mut spans = 0;
        let mut wet_prev = false;
        let mut ok2 = true;
        let mut q = 0.0;
        while q <= q_end {
            // `sampleBad[q]` past the end is undefined (falsy); `sampleWet[q]!` likewise.
            let qi = q as usize;
            if straight.sample_bad.get(qi).copied().unwrap_or(false) {
                ok2 = false;
                break;
            }
            let aa = -straight_len + q * straight.step_s;
            let wet = straight.sample_wet.get(qi).copied().unwrap_or(false);
            if wet && !wet_prev {
                spans += 1;
                span = Some([aa, aa]);
            }
            if wet {
                span.as_mut().unwrap()[1] = aa;
            }
            wet_prev = wet;
            q += 1.0;
        }
        // A bridge ends on dry land before the loop, and spans no more than the era allows.
        if !ok2 || spans > 1 || wet_prev || span.is_some_and(|sp| sp[1] - sp[0] + 8.0 > self.m.max_span) {
            return None;
        }
        Some(match span {
            Some(sp) => vec![[
                straight.at(f64::max(-straight_len, sp[0] - 4.0)),
                straight.at(f64::min(loop_s - shift - 4.0, sp[1] + 4.0)),
            ]],
            None => Vec::new(),
        })
    }

    /// The depot on one side of the branch's end `t0`, if its connections and its ground are free.
    fn depot_site(&self, hd: [f64; 2], t0: [f64; 2], dep_side: f64) -> Option<DepotSite> {
        let m = self.m;
        let (dd, n_turn) = (m.dd, self.once.n_turn);
        // Depot frame in station coordinates: neck J, along hd, across n (sidings on +n).
        let n: [f64; 2] = [-hd[1] * dep_side, hd[0] * dep_side];
        let jj: [f64; 2] = [t0[0] + n[0] * dd, t0[1] + n[1] * dd];
        let at = |aa: f64, cc: f64| -> [f64; 2] {
            [jj[0] + hd[0] * aa + n[0] * cc, jj[1] + hd[1] * aa + n[1] * cc]
        };
        let s_pts: Vec<[f64; 2]> =
            diverge_pts(-m.xd, -dd, 1.0, dd, n_turn).into_iter().map(|[aa, cc]| at(aa, cc)).collect();
        // The connection closing the loop: off siding 0 just inside its buffers.
        let loop_ac = diverge_pts(-m.longest_siding_m + 4.0, 0.0, -1.0, -dd, n_turn);
        let lp: Vec<[f64; 2]> = loop_ac.into_iter().map(|[aa, cc]| at(aa, cc)).collect();
        let mut fine = self.polyline_clear(&s_pts, 0) && self.polyline_clear(&lp, 0);
        // The depot: from the headshunt end back past the buffers, across the sidings and roads.
        let steps_a = f64::max(1.0, ((m.hs_len + m.depot_back) / 8.0).ceil());
        let mut q = 0.0;
        while q <= steps_a && fine {
            let aa = -m.depot_back + ((m.hs_len + m.depot_back) * q) / steps_a;
            let mut cc = -2.0;
            while cc <= m.depot_wide + 0.01 && fine {
                let [ps, py] = at(aa, cc);
                if !self.check(ps, py, 2.0, true) {
                    fine = false;
                }
                cc += 6.0;
            }
            q += 1.0;
        }
        if !fine {
            return None;
        }
        Some(DepotSite { n, jj, s_pts, lp })
    }

    /// The finished plan: the branch from its toe to the depot neck, the bridge and the station's loop for it.
    fn depot_plan(&self, bs: &BranchStart, st: &BranchStraight, shift: f64, bridge: Vec<[[f64; 2]; 2]>, site: DepotSite) -> DepotPlan {
        let once = self.once;
        let (d, n_turn, side_t) = (once.d, once.n_turn, self.side_t);
        let (s_e, plat_end) = (bs.s_e, bs.plat_end);
        // The straight, with the bridge's ends and the loop's turnouts on it.
        let mut straight: Vec<[f64; 2]> = Vec::new();
        for &[p, q] in &bridge {
            straight.push(p);
            straight.push(q);
        }
        straight.push(st.at(self.m.loop_s + 2.0 - shift));
        let mut tail: Vec<[f64; 2]> = st.curve.clone();
        tail.extend_from_slice(&straight);
        tail.extend_from_slice(&site.s_pts);
        let branch: Vec<[f64; 2]> = if self.reverse {
            tail
        } else {
            let mut b = bs.lead.clone();
            b.extend_from_slice(&tail);
            b
        };
        let mut station_loop: Option<Vec<[f64; 2]>> = None;
        if bs.station_loop_ext > 0.0 {
            // The station's loop for the branch (rule 6), outside the track the lead leaves.
            let s0 = s_e * (plat_end + 8.0);
            let s1 = s_e * (plat_end + 8.0 + once.goods_sizes.loop_len_m);
            let mut sl = diverge_pts(s0, side_t * bs.outer_y, s_e, side_t * d, n_turn);
            let mut back = diverge_pts(s1, side_t * bs.outer_y, -s_e, side_t * d, n_turn);
            back.reverse();
            sl.extend(back);
            station_loop = Some(sl);
        }
        DepotPlan {
            end: bs.end,
            branch,
            lead_pts: if self.reverse { 0 } else { bs.lead.len() },
            neck: None,
            J: site.jj,
            hd: st.hd,
            n: site.n,
            hs_len: self.m.hs_len,
            lead_reach: bs.reach,
            loop_: site.lp,
            bridges: bridge,
            station_loop,
        }
    }
}
