//! Walking the moat centreline into dry arcs that end flush in river water and leave gate and
//! rail causeways on dry land.

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;

/// The arcs finished so far, the arc being walked and what the last sample found.
#[derive(Default)]
struct MoatArcWalk {
    arcs: Vec<Vec<Pt>>,
    cur: Vec<Pt>,
    arc_len: f64,
    prev_in_river: bool,
    prev_pt: Option<Pt>,
}

impl MoatArcWalk {
    /// Takes one sample of the centreline: extends the arc over dry clear ground, else ends it.
    fn visit(&mut self, part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, px: f64, py: f64) {
        let (arcs, cur, arc_len) = (&mut self.arcs, &mut self.cur, &mut self.arc_len);
        let (prev_in_river, prev_pt) = (self.prev_in_river, self.prev_pt);
        let in_river = ctx.is_in_river(px, py, 0.0);
        let in_ocean_lake = ctx.is_in_ocean_or_lake(px, py);
        let allowed = ctx.is_on_allowed_bank(px, py);
        let near_corridor = part.is_near_road_or_rail_corridor(px, py, 14.0);
        let ok = !in_ocean_lake && !in_river && allowed && !near_corridor;
        if ok {
            // Emerging from river water: anchor arc start flush inside river bank!
            if cur.is_empty() && prev_in_river {
                if let Some(rp) = prev_pt {
                    cur.push(rp);
                }
            }
            if let Some(&prev) = cur.last() {
                let step_d = crate::math::len2(px - prev[0], py - prev[1]);
                if step_d >= 2.0 {
                    *arc_len += step_d;
                    cur.push([px, py]);
                }
            } else {
                cur.push([px, py]);
            }
        } else {
            // Entering river water: extend arc endpoint flush into river water before flushing!
            if in_river && !cur.is_empty() {
                if let Some(&prev) = cur.last() {
                    let step_d = crate::math::len2(px - prev[0], py - prev[1]);
                    *arc_len += step_d;
                    cur.push([px, py]);
                }
            }
            if cur.len() >= 2 && *arc_len >= 24.0 {
                arcs.push(std::mem::take(cur));
            } else {
                cur.clear();
            }
            *arc_len = 0.0;
        }
        self.prev_in_river = in_river;
        self.prev_pt = Some([px, py]);
    }

    /// The finished arcs, with the last one if it is long enough.
    fn finish(mut self) -> Vec<Vec<Pt>> {
        if self.cur.len() >= 2 && self.arc_len >= 24.0 {
            self.arcs.push(self.cur);
        }
        self.arcs
    }
}

/// Walk the moat centerline, terminating FLUSH into river/creek water (`is_in_river(..., 0.0)`)
/// rather than stopping early at dry bank margins or embankment stubs, while leaving clean gate
/// and rail causeways on dry land.
pub(super) fn walk_moat_arcs(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, centerline: &[Pt]) -> Vec<Vec<Pt>> {
    let mut walk = MoatArcWalk::default();
    for w in centerline.windows(2) {
        let a = w[0];
        let b = w[1];
        let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = ((seg_len / 14.0).ceil() as usize).clamp(1, 32);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            walk.visit(part, ctx, px, py);
        }
    }
    walk.finish()
}
