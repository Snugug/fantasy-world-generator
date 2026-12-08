//! Port of packages/generator/src/rail/square-segment-args.ts.
//!
//! The arguments of `squareSegment`, as its parts take them. The plan parts are `Plan` itself
//! (`&mut self`); the graph `g` and the output `out` are passed beside this as `&mut`.

use crate::gen::rail::plan_square_ends::SquareLine;

/// `SquareSegmentArgs` (less `args`/parts, `g`, `out`).
pub struct SquareSegmentArgs<'s, 'p> {
    pub path: &'p [u32],
    pub run_on: bool,
    pub line: &'s SquareLine<'p>,
    pub si: usize,
}
