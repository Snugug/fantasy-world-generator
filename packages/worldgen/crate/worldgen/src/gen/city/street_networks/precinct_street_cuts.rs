//! A skyport's or teleportation circle's precinct is kept clear of streets (part of encode-new-raw-lines.ts):
//! every street is cut where it would come onto the precinct; a street ending there is the way in.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::RawStreetLine;
use crate::core::{CityStreetTier, InstitutionKind};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::landmarks::{transit_precinct_radius_m, LANDMARK_STREET_MARGIN_M};
use crate::gen::city::site_context::CitySiteContext;

/// Keeps the run as a piece of `item` if it has two points or more, and starts a new run.
fn flush_run(run: &mut Vec<Pt>, kept: &mut Vec<RawStreetLine>, item: &RawStreetLine) {
    if run.len() >= 2 {
        kept.push(RawStreetLine { pts: std::mem::take(run), ..item.clone() });
    }
    run.clear();
}

/// One segment of a street against the precinct's circle: its parts outside the circle join the run.
fn cut_segment_at_circle(item: &RawStreetLine, a: Pt, b: Pt, hub: Pt, r: f64, run: &mut Vec<Pt>, kept: &mut Vec<RawStreetLine>) {
    let inside = |p: Pt| -> bool { crate::math::len2(p[0] - hub[0], p[1] - hub[1]) < r };
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let aa = dx * dx + dy * dy;
    let bb = 2.0 * ((a[0] - hub[0]) * dx + (a[1] - hub[1]) * dy);
    let cc = f64::powf(a[0] - hub[0], 2.0) + f64::powf(a[1] - hub[1], 2.0) - r * r;
    let disc = bb * bb - 4.0 * aa * cc;
    if aa < 1e-12 {
        return;
    }
    if disc <= 0.0 {
        if !inside(a) {
            if run.is_empty() {
                run.push(a);
            }
            run.push(b);
        }
        return;
    }
    let t0 = (-bb - disc.sqrt()) / (2.0 * aa);
    let t1 = (-bb + disc.sqrt()) / (2.0 * aa);
    let at = |t: f64| -> Pt { [a[0] + dx * t, a[1] + dy * t] };
    if t0 > 0.0 && t0 < 1.0 {
        if run.is_empty() {
            run.push(a);
        }
        run.push(at(t0));
        flush_run(run, kept, item);
    } else if t0 >= 1.0 || t1 <= 0.0 {
        if run.is_empty() {
            run.push(a);
        }
        run.push(b);
        return;
    } else {
        flush_run(run, kept, item);
    }
    if t1 < 1.0 {
        run.push(at(f64::max(0.0, t1)));
        run.push(b);
    }
}

/// Splits a street at the circle: each segment's parts outside it.
fn cut_line_at_circle(item: RawStreetLine, hub: Pt, r: f64, kept: &mut Vec<RawStreetLine>) {
    let mut run: Vec<Pt> = Vec::new();
    for i in 0..item.pts.len().saturating_sub(1) {
        cut_segment_at_circle(&item, item.pts[i], item.pts[i + 1], hub, r, &mut run, kept);
    }
    flush_run(&mut run, kept, &item);
}

impl StreetNetworkState {
    /// Cuts every street where it would come onto the precinct about `hub` (radius `r0` and the street's margin).
    fn cut_streets_at_precinct(&mut self, hub: Pt, r0: f64) {
        let mut kept: Vec<RawStreetLine> = Vec::with_capacity(self.raw_lines.len());
        for item in std::mem::take(&mut self.raw_lines) {
            if matches!(item.tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean | CityStreetTier::Bridge) {
                kept.push(item);
                continue;
            }
            let r = r0 + item.width_m / 2.0 + LANDMARK_STREET_MARGIN_M + 0.25;
            let mut touches = false;
            let mut i = 0;
            while i + 1 < item.pts.len() && !touches {
                touches = dist_point_to_segment_sq(hub[0], hub[1], item.pts[i][0], item.pts[i][1], item.pts[i + 1][0], item.pts[i + 1][1])
                    < r * r;
                i += 1;
            }
            if !touches {
                kept.push(item);
                continue;
            }
            // Split at the circle: each segment's parts outside it.
            cut_line_at_circle(item, hub, r, &mut kept);
        }
        self.raw_lines = kept;
        self.bridge_of_raw.clear();
        self.yard_raw.clear();
    }

    /// Cuts the streets at the skyport's and the teleportation circle's precincts.
    pub(super) fn cut_streets_at_precincts(&mut self, ctx: &CitySiteContext) {
        for (hub, kind) in [
            (ctx.transit_hubs.skyport_hub_meters, InstitutionKind::Skyport),
            (ctx.transit_hubs.teleport_hub_meters, InstitutionKind::TeleportationCircle),
        ] {
            let Some(hub) = hub else { continue };
            let Some(r0) = transit_precinct_radius_m(ctx, kind) else { continue };
            self.cut_streets_at_precinct(hub, r0);
        }
    }
}
