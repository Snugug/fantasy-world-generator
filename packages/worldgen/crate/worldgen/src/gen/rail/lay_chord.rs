//! Reading a chord on the ground: its length, climb, steepest sustained grade, highest ground, the
//! part a tunnel takes, and the water it crosses.

use crate::core::geo::haversine_meters;
use crate::gen::rail::lay_cand_key::unit_local;
use crate::gen::rail::lay_pricer::Pricer;
use crate::gen::rail::lay_rules::Chord;
use crate::gen::rail::rail_water::lerp;
use crate::gen::terrain_ground::ground_sampler;
use crate::math::dot;

/// Ground is read along a chord about this often, m.
const SAMPLE_METERS: f64 = 1500.0;

/// The water a chord crosses (read at its midpoint).
#[derive(Default)]
struct Water {
    river_wet_meters: f64,
    river_parallel_meters: f64,
    river_crossings: u16,
    ocean_lake_meters: f64,
}

/// Total climb, highest and lowest of the heights `h`.
fn climb_high_low(h: &[f64]) -> (f64, f64, f64) {
    let (mut climb, mut highest, mut lowest) = (0.0, h[0], h[0]);
    for w in h.windows(2) {
        climb += (w[1] - w[0]).abs();
        if w[1] > highest {
            highest = w[1];
        }
        if w[1] < lowest {
            lowest = w[1];
        }
    }
    (climb, highest, lowest)
}

/// Steepest grade sustained over a window of 2–30 km of heights `h` `spacing` metres apart, with
/// earthworks taking up `earthworks` metres at both ends.
fn sustained_grade(h: &[f64], spacing: f64, earthworks: f64) -> f64 {
    let n = h.len() - 1;
    let min_steps = f64::max(1.0, (2000.0 / spacing).ceil());
    let max_steps = f64::max(min_steps, (30000.0 / spacing).floor());
    let (min_steps, max_steps) = (min_steps as usize, max_steps as usize);
    let mut best = 0.0;
    for i in 0..(n + 1).saturating_sub(min_steps) {
        for j in (i + min_steps)..=n.min(i + max_steps) {
            let g = ((h[j] - h[i]).abs() - 2.0 * earthworks) / ((j - i) as f64 * spacing);
            if g > best {
                best = g;
            }
        }
    }
    best
}

/// The share of the chord (from, to) a tunnel takes where the track climbs at `grade` from each end
/// and stands as high as the lower of the two reaches; None where the ground is nowhere above it.
fn tunnel_span(h: &[f64], grade: f64, spacing: f64, nf: f64) -> Option<(f64, f64)> {
    let n = h.len() - 1;
    let mut first = None;
    let mut last = 0;
    for (i, &hi) in h.iter().enumerate() {
        let track = f64::min(h[0] + grade * i as f64 * spacing, h[n] + grade * (n - i) as f64 * spacing);
        if hi > track {
            first.get_or_insert(i);
            last = i;
        }
    }
    first.map(|first| (f64::max(0.0, (first as f64 - 0.5) / nf), f64::min(1.0, (last as f64 + 0.5) / nf)))
}

impl Pricer<'_> {
    /// Reads the chord from `p0` to `p1` (lon, lat) on the ground; with `check_hydro`, the water
    /// it crosses too.
    pub(crate) fn read_chord(&mut self, check_hydro: bool, p0: [f64; 2], p1: [f64; 2]) -> Chord {
        let ([lon0, lat0], [lon1, lat1]) = (p0, p1);
        let length_meters = haversine_meters(lon0, lat0, lon1, lat1, self.state.meta.planet_radius_meters);
        let nf = f64::max(1.0, (length_meters / SAMPLE_METERS).ceil());
        let spacing = length_meters / nf;
        let mut h = std::mem::take(&mut self.scratch.samples);
        h.clear();
        let mut sampler = ground_sampler(self.tg, self.state);
        h.extend((0..=nf as usize).map(|i| {
            let t = i as f64 / nf;
            f64::max(0.0, sampler.sample(lon0 + (lon1 - lon0) * t, lat0 + (lat1 - lat0) * t))
        }));
        let (climb_meters, highest_meters, lowest_meters) = climb_high_low(&h);
        let rules = self.rules;
        // Where no two samples differ by more than the earthworks take up, no window is steeper than 0.
        let sustained_grade = if length_meters >= 2000.0 && highest_meters - lowest_meters > 2.0 * rules.earthworks_meters {
            sustained_grade(&h, spacing, rules.earthworks_meters)
        } else {
            0.0
        };
        let tunnel = match rules.tunnel_grade {
            Some(grade) if sustained_grade > rules.ruling_gradient => tunnel_span(&h, grade, spacing, nf),
            _ => None,
        };
        self.scratch.samples = h;
        let (tunnel_from, tunnel_to, tunnel_meters) = tunnel.map_or((0.0, 0.0, 0.0), |(f, t)| (f, t, (t - f) * length_meters));
        let water = if check_hydro { self.water_along(p0, p1, length_meters, lowest_meters) } else { Water::default() };
        Chord {
            length_meters,
            climb_meters,
            sustained_grade,
            highest_meters,
            tunnel_from,
            tunnel_to,
            tunnel_meters,
            river_wet_meters: water.river_wet_meters,
            river_parallel_meters: water.river_parallel_meters,
            river_crossings: water.river_crossings,
            ocean_lake_meters: water.ocean_lake_meters,
        }
    }

    /// The water the chord from `p0` to `p1` crosses at its midpoint, standing for its second half.
    fn water_along(&self, p0: [f64; 2], p1: [f64; 2], length_meters: f64, lowest_meters: f64) -> Water {
        let w = self.world;
        let has_hydro = w.river_idx.seg_bbox_hits_hydro(p0, p1, 0.0, 10.0);
        let has_lake = w.lake_idx.bbox_hits_any_lake(p0, p1);
        let check_ocean = lowest_meters <= 15.0 && w.dry_idx.bbox_may_have_water(p0, p1);
        let mut water = Water::default();
        if !(has_hydro || has_lake || check_ocean) {
            return water;
        }
        let step_m = length_meters * 0.5;
        let [lon, lat] = lerp(p0, p1, 0.5);
        let hit = if has_hydro { w.river_idx.query_river_water(lon, lat, 0.0, 10.0) } else { None };
        if let Some(hit) = hit {
            let cos_lat = f64::cos(((p0[1] + p1[1]) * 0.5) * std::f64::consts::PI / 180.0).max(0.15);
            let u_dir = unit_local(p0[0], p0[1], p1[0], p1[1], cos_lat);
            water.river_wet_meters = step_m;
            if dot(u_dir, hit.tangent).abs() > 0.65 {
                water.river_parallel_meters = step_m;
            }
            water.river_crossings = 1;
        } else if (has_lake && w.lake_idx.point_in_any_lake(lon, lat)) || (check_ocean && !w.dry_idx.is_dry_land(lon, lat)) {
            water.ocean_lake_meters = step_m;
        }
        water
    }
}
