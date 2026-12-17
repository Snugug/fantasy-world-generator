//! What `square_segment` is given (beside the plan, the graph and its output).

use crate::gen::rail::plan_square_ends::SquareLine;

/// The line's path, whether it may run on past its ends, the line, and which stretch.
pub struct SquareSegmentArgs<'s, 'p> {
    pub path: &'p [u32],
    pub run_on: bool,
    pub line: &'s SquareLine<'p>,
    pub si: usize,
}
