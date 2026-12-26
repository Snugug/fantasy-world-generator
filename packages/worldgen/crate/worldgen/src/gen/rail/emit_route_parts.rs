//! A route's points put together from its parts: the stretch as laid, and the trunk track it runs on at either end.

use super::emit_trunks::OnTrunk;

/// A route's points from its parts, the tunnels and the runs shared with other routes among them.
#[derive(Default)]
pub(super) struct Parts {
    pub(super) coords: Vec<f32>,
    pub(super) tunnels: Vec<[u32; 2]>,
    pub(super) shared: Vec<[u32; 2]>,
}

impl Parts {
    /// Appends part `pts` (its first point dropped after the first part) with its tunnels `tun`.
    pub(super) fn push(&mut self, pts: &[f32], tun: &[[i64; 2]], shared: bool) {
        let skip: i64 = if !self.coords.is_empty() { 1 } else { 0 };
        let base = (self.coords.len() / 2) as i64 - skip;
        self.coords.extend_from_slice(&pts[(skip * 2) as usize..]);
        for &[a, b] in tun.iter().filter(|&&[a, b]| a >= skip && b >= skip) {
            self.tunnels.push([(base + a) as u32, (base + b) as u32]);
        }
        if shared {
            self.shared.push([base.max(0) as u32, (self.coords.len() / 2 - 1) as u32]);
        }
    }

    /// The trunk's points from the junction on to the station: `tl` read the other way.
    pub(super) fn push_reversed(&mut self, tl: &OnTrunk) {
        let rev: Vec<f32> = tl.coords.as_chunks::<2>().0.iter().rev().flatten().copied().collect();
        let n1 = (tl.coords.len() / 2) as i64 - 1;
        let tun: Vec<[i64; 2]> = tl.tunnels.iter().map(|&[a, b]| [n1 - b, n1 - a]).collect();
        self.push(&rev, &tun, true);
    }
}
