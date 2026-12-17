//! The ring detour fallback for far-round faults: where two parallel main or bulk lines through
//! one non-seat station both carry a far-round pair, every main or bulk line touching it is left out.

use super::drawn_readings::{DrawnFault, DrawnFaults};
use super::plan_world::pair_key_of;
use super::replan_checks::without;
use super::replan_main_lines::{fixed_of, BadMainLine, MainLines};
use super::report::{RailLineKind, ReportLine};
use crate::core::{AdministrativeTier, Settlement};
use rustc_hash::FxHashSet;

impl MainLines<'_, '_> {
    /// Ring detour fallback: when two parallel main/bulk lines through the same non-seat station
    /// both carry a far-round pair (so removing just one leaves the other), every main/bulk line
    /// touching that station is left out, where that fixes faults and breaks no rule anew.
    pub(super) fn ring_fallback(&mut self, base_far: &DrawnFaults) -> Option<BadMainLine> {
        let seat = |s: &&Settlement| s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial;
        let mut non_seats: Vec<u32> = Vec::new();
        for &f in base_far {
            let DrawnFault::FarRound(a, b) = f else { continue };
            for id in [a, b] {
                if self.st.by_id.get(&id).is_some_and(|s| !seat(s)) && !non_seats.contains(&id) {
                    non_seats.push(id);
                }
            }
        }
        for sid in non_seats {
            let main = |l: &&ReportLine| l.kind == RailLineKind::Main || l.kind == RailLineKind::Bulk;
            let touch: Vec<&ReportLine> =
                self.rep.lines.iter().filter(main).filter(|l| l.station_ids.len() >= 2 && l.station_ids.contains(&sid)).collect();
            if touch.len() < 2 {
                continue;
            }
            let mut ends_list: Vec<(u32, u32)> = Vec::new();
            let mut own: FxHashSet<(u32, u32)> = FxHashSet::default();
            for l in &touch {
                let ids = &l.station_ids;
                let e = pair_key_of(ids[0], ids[ids.len() - 1]);
                if !self.st.crowding_lines.contains(&e) && !ends_list.contains(&e) {
                    ends_list.push(e);
                }
                own.extend(super::replan_checks::stretches(ids).filter(|key| self.lines_on.get(key).copied().unwrap_or(0) <= 1));
            }
            if ends_list.is_empty() || own.is_empty() {
                continue;
            }
            let rest = without(&self.all, |p| own.contains(p));
            if !self.keeps(&rest) {
                continue;
            }
            let Some(after) = self.far_within(&rest, base_far) else { continue };
            let fixed = fixed_of(base_far, &after);
            if !fixed.is_empty() {
                return Some(BadMainLine { ends: ends_list, faults: fixed });
            }
        }
        None
    }
}
