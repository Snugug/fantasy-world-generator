//! How strongly a religion is drawn to one candidate site: its theology (tenets, sacred spheres
//! and form), the site's prominence, and its nearness to the faith's centre and holy sites.

use super::context::LandmarkContext;
use super::sacred::{religion_share, SacredCandidate, SacredKind};
use crate::core::{haversine_meters, Religion, ReligionForm};
use rustc_hash::FxHashMap;

/// What a religion's theology says about natural sites.
pub(super) struct ReligionProfile {
    pub id: u32,
    pub groves: bool,
    pub waters: bool,
    pub peaks: bool,
    pub landmarks: bool,
    pub animism: bool,
    /// Discipline, pantheon or patron faiths.
    pub mid_nature: bool,
    pub form: ReligionForm,
    pub max_sacred: usize,
    pub min_score: f64,
    /// The religion's centre and holy sites.
    pub anchors: Vec<(f64, f64)>,
}

/// Whether any deity sphere mentions one of `words` (case-insensitive).
fn sphere_mentions(spheres: &[String], words: &[&str]) -> bool {
    spheres.iter().any(|s| {
        let lower = s.to_ascii_lowercase();
        words.iter().any(|w| lower.contains(w))
    })
}

impl ReligionProfile {
    pub fn new(ctx: &LandmarkContext, r: &Religion, rel_cells: usize) -> Self {
        let has = |t: &str| r.tenets.iter().any(|x| x == t);
        let spheres: Vec<String> = r.deities.iter().map(|d| d.sphere.clone()).collect();
        let groves = has("Sacred Groves") || sphere_mentions(&spheres, &["grove", "root", "canopy", "wood"]);
        let waters = has("Sacred Waters")
            || has("Tidal Offerings")
            || sphere_mentions(&spheres, &["river", "spring", "tide", "sea", "water"]);
        let peaks = has("Highland Sanctuaries") || sphere_mentions(&spheres, &["peak", "stone", "flame", "crag", "ascent", "mountain"]);
        let animism = r.form == ReligionForm::Animism;
        let mid_nature = matches!(r.form, ReligionForm::Discipline | ReligionForm::Pantheon | ReligionForm::Patron);
        let max_sacred = match () {
            _ if animism => [1, 2, 3][usize::from(rel_cells >= 30) + usize::from(rel_cells >= 120)],
            _ if mid_nature && (peaks || waters || groves) && rel_cells >= 140 => 2,
            _ => 1,
        };
        let min_score = if animism { 85.0 } else if mid_nature { 125.0 } else { 155.0 };
        let sites = std::iter::once(r.center_settlement_id).chain(r.holy_site_settlement_ids.iter().copied());
        let anchors = sites.filter_map(|id| ctx.settlement_by_id.get(id)).map(|s| (s.lon, s.lat)).collect();
        let landmarks = has("Sacred Landmarks");
        Self { id: r.id, groves, waters, peaks, landmarks, animism, mid_nature, form: r.form, max_sacred, min_score, anchors }
    }

    /// Neither animist nor a nature-minded mid form: a doctrinal faith.
    pub fn doctrinal(&self) -> bool {
        !self.animism && !self.mid_nature
    }

    /// Whether a tenet or sphere specifically names sites of `kind`.
    pub fn names_kind(&self, kind: SacredKind) -> bool {
        match kind {
            SacredKind::Forest => self.groves,
            SacredKind::Lake => self.waters,
            SacredKind::Peak | SacredKind::Volcano => self.peaks,
        }
    }

    /// The pull of the faith's theology toward a site of `cand`'s kind.
    fn theology_affinity(&self, cand: &SacredCandidate, min_dist_km: f64) -> f64 {
        match cand.kind {
            SacredKind::Volcano => {
                let base = if self.peaks { 130.0 } else if self.animism || self.mid_nature { 65.0 } else { 35.0 };
                base + if cand.active_volcano { 25.0 } else { 0.0 }
            }
            SacredKind::Peak if self.peaks => 125.0,
            SacredKind::Peak if self.animism || matches!(self.form, ReligionForm::Discipline | ReligionForm::Pantheon) => 60.0,
            SacredKind::Peak => if cand.elevation_meters >= 1800.0 { 30.0 } else { 0.0 },
            SacredKind::Lake if self.waters => 130.0,
            SacredKind::Lake if self.animism => 60.0,
            SacredKind::Lake if self.mid_nature => 40.0,
            SacredKind::Lake => if cand.area_km2 >= 300.0 || min_dist_km <= 120.0 { 25.0 } else { 0.0 },
            SacredKind::Forest if self.groves => 135.0,
            SacredKind::Forest => if self.animism && self.landmarks { 70.0 } else { 45.0 },
        }
    }

    /// The bonus for a site this many kilometres from the nearest centre or holy site.
    fn proximity_bonus(&self, min_dist_km: f64) -> f64 {
        match () {
            _ if self.anchors.is_empty() => 0.0,
            _ if min_dist_km <= 120.0 => 70.0,
            _ if min_dist_km <= 280.0 => 45.0,
            _ if min_dist_km <= 550.0 => 20.0,
            _ => 0.0,
        }
    }
}

/// How prominent the site is in its own kind.
fn prominence_score(cand: &SacredCandidate) -> f64 {
    let (elev, area) = (cand.elevation_meters, cand.area_km2);
    match cand.kind {
        SacredKind::Volcano => f64::min(90.0, elev / 40.0 + if cand.active_volcano { 30.0 } else { 0.0 }),
        SacredKind::Peak => crate::math::clamp_nan_lo((elev - 1000.0) / 30.0, 0.0, 85.0),
        SacredKind::Lake => f64::min(80.0, f64::max(1.0, area).ln_1p() * 10.0),
        SacredKind::Forest => crate::math::clamp_nan_hi(55.0 - (area - 2200.0).abs() / 150.0, 5.0, 55.0),
    }
}

/// The score of candidate `i` for the religion of `profile`, or `None` when the religion does not
/// consider it (off its ground, or a forest it has no reason to venerate).
pub(super) fn score_candidate(
    ctx: &LandmarkContext,
    profile: &ReligionProfile,
    cands: &[SacredCandidate],
    counts: &[FxHashMap<u32, usize>],
    i: usize,
    highest_summit: Option<usize>,
) -> Option<f64> {
    let cand = &cands[i];
    if cand.kind == SacredKind::Forest && !profile.animism && !profile.groves && !profile.landmarks {
        return None;
    }
    let min_dist_km = profile
        .anchors
        .iter()
        .map(|&(lon, lat)| haversine_meters(cand.lon, cand.lat, lon, lat, ctx.planet_r) / 1000.0)
        .fold(f64::INFINITY, |m, d| if d < m { d } else { m });
    let primary = ctx.state.cells.religion_id.get(cand.primary_cell as usize).map_or(0, |&r| r as u32);
    let share = religion_share(cands, counts, i, profile.id);
    let on_ground = if cand.kind.is_summit() {
        primary == profile.id || share >= 0.3
    } else {
        share >= if min_dist_km <= 120.0 { 0.35 } else { 0.45 }
    };
    let far_from_doctrine = profile.doctrinal() && !profile.anchors.is_empty() && min_dist_km > 320.0;
    if !on_ground || (far_from_doctrine && highest_summit != Some(i)) {
        return None;
    }
    Some(profile.theology_affinity(cand, min_dist_km) + prominence_score(cand) + profile.proximity_bonus(min_dist_km))
}
