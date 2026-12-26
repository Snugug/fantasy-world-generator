//! What a plan asks of the bans the re-plans make, in the order it asks.
//!
//! A plan reads the sets the re-plans change (seats given no home line, seats joined first, late
//! bans, ends run on, crowding lines) only through the methods here, and each question is written
//! down. A later plan whose sets answer every question asked up to some point the same way makes
//! the same decisions up to that point: that is what lets it start from a checkpoint of the plan
//! before (see plan_resume.rs).

use crate::gen::rail::plan_args::RailPlanArgs;
use crate::gen::rail::replan_state::{LateBan, ReplanState};
use rustc_hash::FxHashSet;
use std::collections::BTreeSet;

/// One question a plan asked of the bans.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BanAsk {
    /// Whether seat `.0` gets no home or late line.
    NoHome(u32),
    /// Whether seat `.0` is joined first.
    SeatFirst(u32),
    /// Whether this late ban is set.
    Late(LateBan),
    /// The stations end `.0` is run on to.
    RunOn(u32),
    /// Whether the line between ends `.0 < .1` is not laid again.
    Crowding(u32, u32),
}

/// The sets a plan's questions are asked of, as one plan read them.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct BanSets {
    pub no_home_seats: FxHashSet<u32>,
    pub seats_first: FxHashSet<u32>,
    pub late_banned: FxHashSet<LateBan>,
    pub run_on_first: BTreeSet<(u32, u32)>,
    pub crowding_lines: FxHashSet<(u32, u32)>,
}

impl BanSets {
    /// The sets `args` carries.
    pub fn of(args: &RailPlanArgs) -> Self {
        BanSets {
            no_home_seats: args.no_home_seats.clone(),
            seats_first: args.seats_first.clone(),
            late_banned: args.late_banned.clone(),
            run_on_first: args.run_on_first.clone(),
            crowding_lines: args.crowding_lines.clone(),
        }
    }

    /// The sets the re-plans hold between plans.
    pub fn of_state(st: &ReplanState) -> Self {
        BanSets {
            no_home_seats: st.no_home_seats.clone(),
            seats_first: st.seats_first.clone(),
            late_banned: st.late_banned.clone(),
            run_on_first: st.run_on_first.clone(),
            crowding_lines: st.crowding_lines.clone(),
        }
    }

    /// Whether `ask` is answered differently by `self` and `other`.
    fn differs_on(&self, other: &BanSets, ask: &BanAsk) -> bool {
        match *ask {
            BanAsk::NoHome(id) => self.no_home_seats.contains(&id) != other.no_home_seats.contains(&id),
            BanAsk::SeatFirst(id) => self.seats_first.contains(&id) != other.seats_first.contains(&id),
            BanAsk::Late(ban) => self.late_banned.contains(&ban) != other.late_banned.contains(&ban),
            BanAsk::RunOn(end) => {
                let all = (end, 0)..=(end, u32::MAX);
                !self.run_on_first.range(all.clone()).eq(other.run_on_first.range(all))
            }
            BanAsk::Crowding(a, b) => self.crowding_lines.contains(&(a, b)) != other.crowding_lines.contains(&(a, b)),
        }
    }

    /// How many of `asked`, from the first, `self` and `other` answer alike.
    pub fn alike_through(&self, other: &BanSets, asked: &[BanAsk]) -> usize {
        asked.iter().position(|ask| self.differs_on(other, ask)).unwrap_or(asked.len())
    }
}

impl RailPlanArgs<'_> {
    /// Writes down a question asked of the bans.
    fn ask(&self, ask: BanAsk) {
        self.asked.borrow_mut().push(ask);
    }

    /// Whether seat `id` gets no home or late line.
    pub fn no_home_seat(&self, id: u32) -> bool {
        self.ask(BanAsk::NoHome(id));
        self.no_home_seats.contains(&id)
    }

    /// Whether seat `id` is joined first.
    pub fn seat_first(&self, id: u32) -> bool {
        self.ask(BanAsk::SeatFirst(id));
        self.seats_first.contains(&id)
    }

    /// Whether late ban `ban` is set.
    pub fn late_ban(&self, ban: LateBan) -> bool {
        self.ask(BanAsk::Late(ban));
        self.late_banned.contains(&ban)
    }

    /// The stations end `end` is run on to in a second try, by id.
    pub fn run_ons_of(&self, end: u32) -> Vec<u32> {
        self.ask(BanAsk::RunOn(end));
        self.run_on_first.range((end, 0)..=(end, u32::MAX)).map(|k| k.1).collect()
    }

    /// Whether the main or bulk line between ends `pair` (lower id first) is not laid again.
    pub fn crowding_line(&self, pair: (u32, u32)) -> bool {
        self.ask(BanAsk::Crowding(pair.0, pair.1));
        self.crowding_lines.contains(&pair)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn questions_are_alike_up_to_the_first_one_a_new_ban_answers_differently() {
        let before = BanSets::default();
        let mut after = BanSets::default();
        after.late_banned.insert(LateBan::To(7, 9));
        let asked = [BanAsk::NoHome(7), BanAsk::Crowding(3, 7), BanAsk::Late(LateBan::To(7, 9)), BanAsk::Late(LateBan::To(7, 4))];
        assert_eq!(before.alike_through(&after, &asked), 2);
        assert_eq!(before.alike_through(&after, &asked[..2]), 2, "a ban no question reached leaves every answer alike");
    }

    #[test]
    fn an_end_run_on_to_one_more_station_answers_its_run_on_question_differently() {
        let mut before = BanSets::default();
        before.run_on_first.insert((5, 11));
        let mut after = before.clone();
        after.run_on_first.insert((5, 12));
        after.run_on_first.insert((8, 2));
        assert_eq!(before.alike_through(&after, &[BanAsk::RunOn(4), BanAsk::RunOn(5)]), 1);
        assert_eq!(before.alike_through(&after, &[BanAsk::RunOn(4), BanAsk::RunOn(6)]), 2);
    }
}
