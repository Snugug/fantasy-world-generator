//! The stretch of a river stem that is steered onto its shoreline.

use crate::gen::spline::Point2D;

/// A stem's parallel per-vertex vectors (always edited together) and, once it is known, the
/// point where the stem meets its shoreline with the outward normal there.
pub(super) struct CoastalStem<'a> {
    pub pts: &'a mut Vec<Point2D>,
    pub flux: &'a mut Vec<f64>,
    pub widths: &'a mut Vec<f64>,
    pub slopes: &'a mut Vec<f64>,
    pub mouth_blends: &'a mut Vec<f64>,
    pub shore_pt: &'a mut Option<Point2D>,
    pub shore_outward_normal: &'a mut Option<[f64; 2]>,
}

impl CoastalStem<'_> {
    /// Keeps the first `keep` vertices of every per-vertex vector.
    pub(super) fn truncate(&mut self, keep: usize) {
        self.pts.truncate(keep);
        self.flux.truncate(keep);
        self.widths.truncate(keep);
        self.slopes.truncate(keep);
        self.mouth_blends.truncate(keep);
    }

    /// Records the shoreline point `sp` the stem now ends on and the outward normal `wn` there.
    pub(super) fn set_shore(&mut self, sp: Point2D, wn: [f64; 2]) {
        *self.shore_pt = Some(sp);
        *self.shore_outward_normal = Some(wn);
    }
}
