//! City-footprint road handoff clipping and rail hub deflection / station throat cutting
//! used by `macro_lines.rs` at `z >= 7`.

use super::macro_lines::{ActiveCityFootprint, RailThroatFrame};
use crate::math::len2;

pub fn poly_bbox(pts: &[[f64; 2]]) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    [x0, y0, x1, y1]
}

fn point_in_ring(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = ring.len();
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (a, b) = (ring[i], ring[j]);
        let crosses = (a[1] > p[1]) != (b[1] > p[1]);
        if crosses && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn flush_run(cur: &mut Vec<[f64; 2]>, out: &mut Vec<Vec<[f64; 2]>>) {
    if cur.len() >= 2 {
        out.push(std::mem::take(cur));
    } else {
        cur.clear();
    }
}

fn clip_runs_outside_predicate(runs: Vec<Vec<[f64; 2]>>, inside_fn: impl Fn([f64; 2]) -> bool) -> Vec<Vec<[f64; 2]>> {
    let mut out = Vec::new();
    for run in runs {
        let mut cur: Vec<[f64; 2]> = Vec::new();
        for win in run.windows(2) {
            let (a, b) = (win[0], win[1]);
            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            if inside_fn(mid) {
                flush_run(&mut cur, &mut out);
                continue;
            }
            if cur.is_empty() {
                cur.push(a);
            }
            cur.push(b);
        }
        flush_run(&mut cur, &mut out);
    }
    out
}

/// Hands regional land highways off at each city's urban hull (or disk) and cuts across stations.
pub fn adjust_road_runs(
    mut runs: Vec<Vec<[f64; 2]>>,
    cities: &[ActiveCityFootprint],
    skip_handoff: bool,
) -> Vec<Vec<[f64; 2]>> {
    if !skip_handoff {
        for city in cities {
            if let Some(ref hull) = city.urban_hull {
                let b = city.urban_box;
                runs = clip_runs_outside_predicate(runs, |p| {
                    p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && point_in_ring(p, hull)
                });
            } else {
                let r2 = city.road_handoff_r * city.road_handoff_r;
                runs = clip_runs_outside_predicate(runs, |p| {
                    let (dx, dy) = (p[0] - city.origin_x, p[1] - city.origin_y);
                    dx * dx + dy * dy < r2
                });
            }
            if runs.is_empty() {
                return runs;
            }
        }
    }
    for city in cities {
        if let Some(ref quad) = city.station_quad {
            let b = poly_bbox(quad);
            runs = clip_runs_outside_predicate(runs, |p| {
                p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3] && point_in_ring(p, quad)
            });
        }
    }
    runs
}

fn deflect_rail_point(p: [f64; 2], city: &ActiveCityFootprint, th: &RailThroatFrame) -> [f64; 2] {
    let sx = th.hub_x - city.origin_x;
    let sy = th.hub_y - city.origin_y;
    let d = len2(p[0] - city.origin_x, p[1] - city.origin_y);
    if d >= th.deflect_r || th.deflect_r <= 1e-6 {
        return p;
    }
    let w = 0.5 * (1.0 + (std::f64::consts::PI * d / th.deflect_r).cos());
    [p[0] + sx * w, p[1] + sy * w]
}

fn inside_station_throat(p: [f64; 2], th: &RailThroatFrame, margin: f64) -> bool {
    let (dx, dy) = (p[0] - th.hub_x, p[1] - th.hub_y);
    let along = dx * th.ux + dy * th.uy;
    let across = (-dx * th.uy + dy * th.ux).abs();
    along >= -th.lb && along <= th.la && across <= margin
}

fn split_run_at_throat(
    run: Vec<[f64; 2]>,
    th: &RailThroatFrame,
    margin: f64,
    kept: &mut Vec<Vec<[f64; 2]>>,
    through: &mut Vec<Vec<[f64; 2]>>,
) {
    let (mut out_run, mut in_run) = (Vec::new(), Vec::new());
    for win in run.windows(2) {
        let mid = [(win[0][0] + win[1][0]) * 0.5, (win[0][1] + win[1][1]) * 0.5];
        if inside_station_throat(mid, th, margin) {
            flush_run(&mut out_run, kept);
            if th.fade_between {
                if in_run.is_empty() {
                    in_run.push(win[0]);
                }
                in_run.push(win[1]);
            }
        } else {
            flush_run(&mut in_run, through);
            if out_run.is_empty() {
                out_run.push(win[0]);
            }
            out_run.push(win[1]);
        }
    }
    flush_run(&mut out_run, kept);
    flush_run(&mut in_run, through);
}

/// Deflects macro rail stretches onto active station hubs (splicing solved `CityRailApproach`
/// curves when available) and splits/fades inside station throats.
pub fn adjust_rail_runs(
    mut runs: Vec<Vec<[f64; 2]>>,
    route_id: u32,
    cities: &[ActiveCityFootprint],
    through_runs: &mut Vec<Vec<[f64; 2]>>,
) -> Vec<Vec<[f64; 2]>> {
    for city in cities {
        if let Some(approach) = super::rail_approach::find_solved_approach(city, route_id) {
            let mut next = Vec::with_capacity(runs.len());
            for run in runs {
                match super::rail_approach::apply_solved_approach(&run, approach, city, through_runs) {
                    Some(spliced) => {
                        if spliced.len() >= 2 {
                            next.push(spliced);
                        }
                    }
                    None => next.push(run),
                }
            }
            runs = next;
            continue;
        }
        let Some(ref th) = city.rail_throat else { continue };
        for run in &mut runs {
            for p in run.iter_mut() {
                *p = deflect_rail_point(*p, city, th);
            }
        }
        if !th.cut_between && !th.fade_between {
            continue;
        }
        let margin = (24.0 * city.tu_per_m).max(8.0);
        let mut kept = Vec::new();
        for run in runs {
            split_run_at_throat(run, th, margin, &mut kept, through_runs);
        }
        runs = kept;
    }
    runs
}
