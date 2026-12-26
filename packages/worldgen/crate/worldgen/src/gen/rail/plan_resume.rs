//! Carrying a plan on from where the plan before it would first differ.
//!
//! Between two plans of a world only the barred steps, the exempt spurs and the five ban sets
//! change. A plan reads the barred steps everywhere and the exempt spurs when it emits, but the
//! ban sets only by the questions plan_bans.rs writes down. So a plan whose barred steps are the
//! last plan's makes the last plan's decisions for as long as its ban sets answer the last plan's
//! questions alike: up to the first question answered differently, the two are one plan. Marks are
//! the places a plan can be picked up at (before each place of the second pass over the major
//! places, and before the seats, the gaps, the relay and the tidying); a checkpoint is a mark with
//! a copy of the plan's state there (plan_state.rs). A plan starts from its last checkpoint that
//! lies before the first question answered differently, and where every question is answered
//! alike and the exempt spurs are the same, the plan is the last plan again and is not made.

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_bans::{BanAsk, BanSets};
use crate::gen::rail::plan_state::PlanState;
use rustc_hash::FxHashSet;

/// The most checkpoints kept: the first and the latest ones.
const CHECKPOINTS_MOST: usize = 3;

/// Where a plan is picked up.
#[derive(Clone)]
pub enum ResumeAt<'a> {
    /// Before the first trunk: the whole plan.
    Start,
    /// Before place `next` of the second pass's `list`.
    SecondPass { list: Vec<&'a Settlement>, next: usize },
    Seats,
    Gaps,
    Relay,
    Tidy,
}

impl ResumeAt<'_> {
    /// The place's rank in a plan's order.
    pub fn rank(&self) -> u8 {
        match self {
            ResumeAt::Start => 0,
            ResumeAt::SecondPass { .. } => 1,
            ResumeAt::Seats => 2,
            ResumeAt::Gaps => 3,
            ResumeAt::Relay => 4,
            ResumeAt::Tidy => 5,
        }
    }
}

/// A mark of a plan with a copy of the plan's state there.
struct Checkpoint<'a> {
    /// Which of the plan's marks, from 0.
    mark: usize,
    /// How many questions the plan had asked of the bans.
    asked: usize,
    at: ResumeAt<'a>,
    state: PlanState<'a>,
}

/// What the last plan leaves the next to carry on from.
#[derive(Default)]
pub struct PlanResume<'a> {
    /// Whether a plan has been made.
    made: bool,
    /// The last plan's barred steps, exempt spurs and ban sets.
    barred: FxHashSet<u32>,
    exempt: FxHashSet<u32>,
    sets: BanSets,
    /// Every question the last plan asked, in order.
    asked: Vec<BanAsk>,
    /// How many questions the last plan had asked at each of its marks.
    marks: Vec<usize>,
    /// Checkpoints of the last plan, in mark order.
    checkpoints: Vec<Checkpoint<'a>>,
    /// The mark the plan being made keeps a checkpoint at: the last one before the question it
    /// first answered differently, where the next plan is likeliest to differ again.
    keep_at: Option<usize>,
}

impl PlanResume<'_> {
    /// Whether a plan with these barred steps, exempt spurs and ban sets would be the last plan again.
    pub fn same_again(&self, barred: &FxHashSet<u32>, exempt: &FxHashSet<u32>, sets: &BanSets) -> bool {
        self.made && self.barred == *barred && self.exempt == *exempt && self.sets.alike_through(sets, &self.asked) == self.asked.len()
    }
}

impl<'a> Plan<'a> {
    /// Where this plan starts: at the last plan's latest checkpoint the bans leave standing (the
    /// plan made what the last plan was there), else at the start.
    pub(crate) fn resume(&mut self) -> ResumeAt<'a> {
        let now = BanSets::of(&self.args);
        let r = &mut self.args.resume;
        let alike = if r.made && r.barred == self.args.barred { r.sets.alike_through(&now, &r.asked) } else { 0 };
        if !r.made || r.barred != self.args.barred {
            r.checkpoints.clear();
        }
        r.checkpoints.retain(|c| c.asked <= alike);
        r.keep_at = r.marks.iter().rposition(|&asked| asked <= alike);
        r.sets = now;
        r.barred.clone_from(&self.args.barred);
        r.exempt.clone_from(&self.args.spur_exempt);
        let Some(c) = r.checkpoints.last() else {
            r.marks.clear();
            self.args.memo.start_round();
            return ResumeAt::Start;
        };
        let (at, state) = (c.at.clone(), c.state.clone());
        r.marks.truncate(c.mark + 1);
        r.asked.truncate(c.asked);
        *self.args.asked.borrow_mut() = std::mem::take(&mut r.asked);
        self.put_state(state);
        at
    }

    /// A mark: the plan can be picked up at `at` from here. A checkpoint is kept at a plan's
    /// first mark and at the mark the plan was told to keep one at.
    pub(crate) fn mark(&mut self, at: impl FnOnce() -> ResumeAt<'a>) {
        let asked = self.args.asked.borrow().len();
        let r = &mut self.args.resume;
        let mark = r.marks.len();
        r.marks.push(asked);
        if mark != 0 && r.keep_at != Some(mark) {
            return;
        }
        let checkpoint = Checkpoint { mark, asked, at: at(), state: self.state_now() };
        let kept = &mut self.args.resume.checkpoints;
        kept.push(checkpoint);
        if kept.len() > CHECKPOINTS_MOST {
            kept.remove(1);
        }
    }

    /// The plan's questions are kept for the next plan.
    pub(crate) fn keep_asked(&mut self) {
        self.args.resume.asked = self.args.asked.take();
        self.args.resume.made = true;
    }
}
