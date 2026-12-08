//! Port of packages/generator/src/city/site-context/station-outline.ts.

use crate::gen::city::station_layout::StationLayout;

/// The station proper (tracks, platforms, building, forecourt; not a freight branch) as a rectangle along its axis, local metres.
pub fn station_outline(lay: &StationLayout) -> Vec<[f64; 2]> {
    let mut s0 = f64::INFINITY;
    let mut s1 = f64::NEG_INFINITY;
    let mut c0 = f64::INFINITY;
    let mut c1 = f64::NEG_INFINITY;
    for &[ax, ay, bx, by, r] in &lay.core_segs {
        for [x, y] in [[ax, ay], [bx, by]] {
            let sv = (x - lay.hub[0]) * lay.u[0] + (y - lay.hub[1]) * lay.u[1];
            let cv = (x - lay.hub[0]) * lay.l[0] + (y - lay.hub[1]) * lay.l[1];
            s0 = fmg_js::min(s0, sv - r);
            s1 = fmg_js::max(s1, sv + r);
            c0 = fmg_js::min(c0, cv - r);
            c1 = fmg_js::max(c1, cv + r);
        }
    }
    let at = |sv: f64, cv: f64| -> [f64; 2] {
        [lay.hub[0] + lay.u[0] * sv + lay.l[0] * cv, lay.hub[1] + lay.u[1] * sv + lay.l[1] * cv]
    };
    vec![at(s0, c0), at(s1, c0), at(s1, c1), at(s0, c1)]
}
