//! Orchestrates the `taklamakan` intermontane / endorheic basin landmass template (#28).
//!
//! Generates an organic, geologically diverse continental interior basin framed by sweeping,
//! curved, two-sided orogenic mountain ranges, natural passes, piedmont foothills, and broad
//! rolling outer steppes/plateaus — never a rectangular picture-frame wall along map edges.

use super::heightmap_generator::{HeightmapGenerator, InvertAxes};
use super::taklamakan_field::evaluate_taklamakan_field;
use super::taklamakan_layout::build_taklamakan_layout;

/// Heightmap template script for `taklamakan`: an authentic intermontane / endorheic basin
/// framed by curved interior & mid-zone mountain ranges with rolling outer plateaus.
pub fn template_script_taklamakan(gen: &mut HeightmapGenerator<'_>) -> [f64; 2] {
    gen.invert(0.5, InvertAxes::XY);
    let layout = build_taklamakan_layout(&mut gen.rng, gen.span_x, gen.span_y);
    evaluate_taklamakan_field(gen, &layout);
    // Light smoothing removes 1-cell Voronoi noise artifacts while keeping crisp alpine spines.
    gen.smooth(1.45);
    [0.95, 1.0]
}
