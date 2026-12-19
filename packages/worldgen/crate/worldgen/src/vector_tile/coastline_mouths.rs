//! Opens the coastlines where rivers, estuaries and deltas meet the sea or a lake: the stretch of
//! coast inside each mouth is cut out analytically.

use super::coastlines::StaticLineRaw;
use super::flat_clip_ring::FlatClipRing;
use super::voronoi_topo::Pt;
use crate::core::River;

struct MouthOpening {
    mid_lon: f64,
    mid_lat: f64,
    radius_m: f64,
    m_per_deg_lon: f64,
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
    coast_cat: u8,
}

impl MouthOpening {
    /// The circle to cut from the coast around a mouth's opening span; none for a missing or too narrow one.
    fn from_span(span: Option<[[f64; 2]; 2]>, mouth_wid: i32, m_per_deg_lat: f64) -> Option<MouthOpening> {
        let [[lx, ly], [rx, ry]] = span?;
        if mouth_wid < 0 {
            return None;
        }
        let mid_lon = (lx + rx) * 0.5;
        let mid_lat = (ly + ry) * 0.5;
        let m_per_deg_lon = m_per_deg_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let half_span = crate::math::len2((rx - lx) * m_per_deg_lon, (ry - ly) * m_per_deg_lat) * 0.5;
        let is_lake = mouth_wid >= 1;
        if half_span < if is_lake { 1.0 } else { 8.0 } {
            return None;
        }
        let radius_m = (half_span * 1.06).max(if is_lake { 18.0 } else { 36.0 });
        let r_lat = radius_m / m_per_deg_lat;
        let r_lon = radius_m / m_per_deg_lon;
        Some(MouthOpening {
            mid_lon,
            mid_lat,
            radius_m,
            m_per_deg_lon,
            min_lon: mid_lon - r_lon,
            max_lon: mid_lon + r_lon,
            min_lat: mid_lat - r_lat,
            max_lat: mid_lat + r_lat,
            coast_cat: if is_lake { 2 } else { 1 },
        })
    }

    /// The part of segment `a`-`b` (as a parameter range) inside this opening's circle, if any.
    fn cut_of_segment(&self, a: Pt, b: Pt, m_per_deg_lat: f64) -> Option<(f64, f64)> {
        let o = self;
        let ax = (a[0] - o.mid_lon) * o.m_per_deg_lon;
        let ay = (a[1] - o.mid_lat) * m_per_deg_lat;
        let dx = (b[0] - a[0]) * o.m_per_deg_lon;
        let dy = (b[1] - a[1]) * m_per_deg_lat;
        let r2 = o.radius_m * o.radius_m;
        let qa = dx * dx + dy * dy;
        if qa < 1e-6 {
            if ax * ax + ay * ay <= r2 {
                return Some((0.0, 1.0));
            }
            return None;
        }
        let qb = 2.0 * (ax * dx + ay * dy);
        let qc = ax * ax + ay * ay - r2;
        let disc = qb * qb - 4.0 * qa * qc;
        if disc <= 0.0 {
            return None;
        }
        let sq = disc.sqrt();
        let t0 = ((-qb - sq) / (2.0 * qa)).clamp(0.0, 1.0);
        let t1 = ((-qb + sq) / (2.0 * qa)).clamp(0.0, 1.0);
        if t1 - t0 > 1e-6 {
            return Some((t0, t1));
        }
        None
    }
}

/// The mouth openings and river-water outlines of every river, which the coast is cut against.
fn collect_mouth_masks<'a>(rivers: &'a [River], m_per_deg_lat: f64) -> (Vec<MouthOpening>, Vec<FlatClipRing<'a>>) {
    let mut openings: Vec<MouthOpening> = Vec::new();
    let mut poly_masks: Vec<FlatClipRing<'_>> = Vec::new();
    let mut add_opening = |span: Option<[[f64; 2]; 2]>, mouth_wid: i32| {
        if let Some(opening) = MouthOpening::from_span(span, mouth_wid, m_per_deg_lat) {
            openings.push(opening);
        }
    };

    for r in rivers {
        add_opening(r.mouth_opening_span, r.mouth_waterbody_id);
        if let Some(src_wid) = r.source_lake_waterbody_id {
            if src_wid >= 1 {
                add_opening(r.source_opening_span, src_wid as i32);
            }
        }
        for ch in r.channels.as_deref().unwrap_or(&[]) {
            add_opening(ch.mouth_opening_span, ch.mouth_waterbody_id);
        }
        for poly in r.water_polygons.as_deref().unwrap_or(&[]) {
            if poly.outer_ring.len() < 6 {
                continue;
            }
            let coast_cat = if poly.mouth_target == 0 { 1 } else { 2 };
            if coast_cat == 1 {
                let max_b = poly.outer_mouth_blend.iter().copied().fold(0.0_f32, f32::max);
                if max_b < 0.25 {
                    continue;
                }
            }
            if let Some(idx) = FlatClipRing::new(&poly.outer_ring[..], coast_cat) {
                poly_masks.push(idx);
            }
        }
    }
    (openings, poly_masks)
}

/// The coastline features cut so far, and the scratch list of cut ranges for the segment in hand.
struct CoastlineClipper {
    m_per_deg_lat: f64,
    out: Vec<StaticLineRaw>,
    next_id: u32,
    excluded: Vec<(f64, f64)>,
}

/// The coastline features with every river mouth cut out of them, renumbered in order.
pub(super) fn clip_coastline_mouths(raw: Vec<StaticLineRaw>, rivers: &[River], planet_radius_m: f64) -> Vec<StaticLineRaw> {
    let m_per_deg_lat = (planet_radius_m * std::f64::consts::PI) / 180.0;
    let (openings, poly_masks) = collect_mouth_masks(rivers, m_per_deg_lat);

    if openings.is_empty() && poly_masks.is_empty() {
        return raw;
    }

    let mut clipper = CoastlineClipper { m_per_deg_lat, out: Vec::with_capacity(raw.len()), next_id: 1u32, excluded: Vec::new() };
    for feat in raw {
        clipper.clip_feature(feat, &openings, &poly_masks);
    }
    clipper.out
}

/// The longitude/latitude box around a line, as (min lon, min lat, max lon, max lat).
fn bounding_box(pts: &[Pt]) -> (f64, f64, f64, f64) {
    let (mut min_lon, mut min_lat, mut max_lon, mut max_lat) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts {
        min_lon = min_lon.min(x);
        min_lat = min_lat.min(y);
        max_lon = max_lon.max(x);
        max_lat = max_lat.max(y);
    }
    (min_lon, min_lat, max_lon, max_lat)
}

impl CoastlineClipper {
    /// Emits one coastline feature with the mouths near it cut out; whole when none is near.
    fn clip_feature(&mut self, feat: StaticLineRaw, openings: &[MouthOpening], poly_masks: &[FlatClipRing<'_>]) {
        let coast_group = if feat.cat == 2.0 || feat.cat == 3.0 { 2u8 } else { 1u8 };
        if feat.pts.len() < 2 {
            return;
        }
        let (min_lon, min_lat, max_lon, max_lat) = bounding_box(&feat.pts);
        let local_o: Vec<&MouthOpening> = openings
            .iter()
            .filter(|o| o.coast_cat == coast_group && !(o.max_lon < min_lon || o.min_lon > max_lon || o.max_lat < min_lat || o.min_lat > max_lat))
            .collect();
        let local_p: Vec<&FlatClipRing<'_>> = poly_masks
            .iter()
            .filter(|pm| pm.coast_cat == coast_group && !(pm.max_x < min_lon || pm.min_x > max_lon || pm.max_y < min_lat || pm.min_y > max_lat))
            .collect();
        if local_o.is_empty() && local_p.is_empty() {
            self.out.push(StaticLineRaw { fid: self.next_id as f32, ..feat });
            self.next_id += 1;
            return;
        }
        let mut run: Vec<Pt> = Vec::new();
        for w in feat.pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            self.find_cuts(a, b, &local_o, &local_p);
            if self.excluded.is_empty() {
                if run.is_empty() {
                    run.push(a);
                }
                run.push(b);
                continue;
            }
            self.keep_uncut_parts(&feat, &mut run, a, b);
        }
        self.flush_run(&feat, &mut run);
    }

    /// Ends the run of kept points: emits it as a feature if it is a line, and empties it.
    fn flush_run(&mut self, feat: &StaticLineRaw, run: &mut Vec<Pt>) {
        if run.len() >= 2 {
            self.out.push(StaticLineRaw {
                fid: self.next_id as f32,
                cat: feat.cat,
                scalar_a: feat.scalar_a,
                scalar_b: feat.scalar_b,
                pts: std::mem::take(run),
            });
            self.next_id += 1;
        } else {
            run.clear();
        }
    }

    /// Fills `excluded` with the parameter ranges of segment `a`-`b` that fall inside a mouth.
    fn find_cuts(&mut self, a: Pt, b: Pt, local_o: &[&MouthOpening], local_p: &[&FlatClipRing<'_>]) {
        let excluded = &mut self.excluded;
        excluded.clear();
        let (s_min_x, s_max_x) = (a[0].min(b[0]), a[0].max(b[0]));
        let (s_min_y, s_max_y) = (a[1].min(b[1]), a[1].max(b[1]));
        for o in local_o {
            if s_max_x < o.min_lon || s_min_x > o.max_lon || s_max_y < o.min_lat || s_min_y > o.max_lat {
                continue;
            }
            if let Some(cut) = o.cut_of_segment(a, b, self.m_per_deg_lat) {
                excluded.push(cut);
            }
        }
        for pm in local_p {
            if s_max_x < pm.min_x || s_min_x > pm.max_x || s_max_y < pm.min_y || s_min_y > pm.max_y {
                continue;
            }
            pm.clip_segment(a[0], a[1], b[0], b[1], excluded);
        }
    }

    /// Adds the parts of segment `a`-`b` outside the `excluded` ranges to the run, ending it at each cut.
    fn keep_uncut_parts(&mut self, feat: &StaticLineRaw, run: &mut Vec<Pt>, a: Pt, b: Pt) {
        self.excluded.sort_unstable_by(|u, v| u.0.total_cmp(&v.0));
        let mut cursor = 0.0_f64;
        for i in 0..self.excluded.len() {
            let (e0, e1) = self.excluded[i];
            if e0 > cursor + 1e-6 {
                let p0 = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
                let p1 = [a[0] + (b[0] - a[0]) * e0, a[1] + (b[1] - a[1]) * e0];
                if run.is_empty() {
                    run.push(p0);
                }
                run.push(p1);
            }
            if e1 > cursor {
                self.flush_run(feat, run);
                cursor = e1;
            }
        }
        if cursor < 1.0 - 1e-6 {
            let p0 = [a[0] + (b[0] - a[0]) * cursor, a[1] + (b[1] - a[1]) * cursor];
            if run.is_empty() {
                run.push(p0);
            }
            run.push(b);
        } else {
            self.flush_run(feat, run);
        }
    }
}
