//! Parametric macro-basin plans for the `mediterranean` / `inland-sea` tectonic regime (#60).
//!
//! Defines the geometric types, orientation-aware `(s, t) -> (u, v)` projection, signed-distance
//! basin field evaluator, and entry point dispatching into the six distinct basin archetypes in
//! `mediterranean_archetypes.rs`.

use super::build_warp_grid::clamp;
use super::mediterranean_archetypes::{
    plan_classical, plan_forked_branching, plan_landlocked, plan_rift_trough, plan_twin_strait, plan_wide_mouth,
};
use crate::core::Prng;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediterraneanArchetype {
    /// Elongated curved 2–3 sub-basin sea with a narrow gateway strait, bold peninsulas, and major islands.
    ClassicalMultiBasin,
    /// Semi-enclosed sea with two oceanic gateways (opposite or orthogonal edges) and constricting capes.
    TwinStraitChannel,
    /// Y-shaped or trident-forked branching inland sea around a central dividing peninsula (Baltic style).
    ForkedBranchingSea,
    /// Oblique diagonal/curved tectonic rift trough with forked inner tip (Red Sea / Sea of Cortez style).
    RiftTroughSea,
    /// Broad three-sided sea opening through a wide mouth framed by pincer capes and a barrier island arc.
    WideMouthGulf,
    /// Completely land-ringed multi-basin great inland sea with zero border water breach (Caspian/Black style).
    LandlockedGreatSea,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BasinEdge {
    West,
    East,
    South,
    North,
}

#[derive(Clone, Copy, Debug)]
pub struct BasinLobe {
    pub cx: f64,
    pub cy: f64,
    pub rx: f64,
    pub ry: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub depth_bias: f64,
}

#[derive(Clone, Debug)]
pub struct StraitSpec {
    pub edge: BasinEdge,
    pub mouth_u: f64,
    pub mouth_v: f64,
    pub waypoints: Vec<[f64; 2]>,
    pub half_width: f64,
    pub outer_gulf_radius: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct PeninsulaSpec {
    pub root: [f64; 2],
    pub knee: [f64; 2],
    pub tip: [f64; 2],
    pub base_width: f64,
    pub tip_width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct IslandSpec {
    pub cx: f64,
    pub cy: f64,
    pub length: f64,
    pub angle: f64,
    pub peak: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct IslandChainSpec {
    pub start: [f64; 2],
    pub angle: f64,
    pub curve: f64,
    pub count: usize,
    pub step_frac: f64,
}

#[derive(Clone, Debug)]
pub struct MediterraneanPlan {
    pub archetype: MediterraneanArchetype,
    pub portrait_swap: bool,
    pub lobes: Vec<BasinLobe>,
    pub straits: Vec<StraitSpec>,
    pub peninsulas: Vec<PeninsulaSpec>,
    pub major_islands: Vec<IslandSpec>,
    pub island_chains: Vec<IslandChainSpec>,
}

/// Maps `(s, t)` in major/minor basin frame into canonical `(u, v)`.
#[inline]
pub(super) fn orient_pt(s: f64, t: f64, swap: bool) -> [f64; 2] {
    if swap { [t, s] } else { [s, t] }
}

/// Maps a `BasinEdge` from major/minor frame into canonical `(u, v)` edge space.
#[inline]
pub(super) fn orient_edge(edge: BasinEdge, swap: bool) -> BasinEdge {
    if !swap {
        return edge;
    }
    match edge {
        BasinEdge::West => BasinEdge::South,
        BasinEdge::East => BasinEdge::North,
        BasinEdge::South => BasinEdge::West,
        BasinEdge::North => BasinEdge::East,
    }
}

pub(super) fn make_lobe(s: f64, t: f64, rs: f64, rt: f64, angle_rad: f64, depth_bias: f64, swap: bool) -> BasinLobe {
    let [cx, cy] = orient_pt(s, t, swap);
    let (rx, ry, a) = if swap {
        (rt, rs, std::f64::consts::FRAC_PI_2 - angle_rad)
    } else {
        (rs, rt, angle_rad)
    };
    BasinLobe { cx, cy, rx, ry, cos_a: a.cos(), sin_a: a.sin(), depth_bias }
}

pub(super) fn make_peninsula(
    root: [f64; 2],
    knee: [f64; 2],
    tip: [f64; 2],
    base_width: f64,
    tip_width: f64,
    height: f64,
    swap: bool,
) -> PeninsulaSpec {
    PeninsulaSpec {
        root: orient_pt(root[0], root[1], swap),
        knee: orient_pt(knee[0], knee[1], swap),
        tip: orient_pt(tip[0], tip[1], swap),
        base_width,
        tip_width,
        height,
    }
}

pub(super) fn make_strait(
    edge: BasinEdge,
    mouth_pos: f64,
    inner_st: [f64; 2],
    half_width: f64,
    outer_gulf_radius: f64,
    rng: &mut Prng,
    swap: bool,
) -> StraitSpec {
    let mp = clamp(mouth_pos, 0.16, 0.84);
    let (m_s, m_t, in_n_s, in_n_t) = match edge {
        BasinEdge::West => (0.01, mp, 1.0, 0.0),
        BasinEdge::East => (0.99, mp, -1.0, 0.0),
        BasinEdge::South => (mp, 0.01, 0.0, 1.0),
        BasinEdge::North => (mp, 0.99, 0.0, -1.0),
    };
    let sign = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
    let bend1 = sign * rng.range(0.05, 0.10);
    let bend2 = -sign * rng.range(0.02, 0.06);
    let ds = inner_st[0] - m_s;
    let dt = inner_st[1] - m_t;
    let w1 = [
        clamp(m_s + ds * 0.34 - in_n_t * bend1, 0.04, 0.96),
        clamp(m_t + dt * 0.34 + in_n_s * bend1, 0.04, 0.96),
    ];
    let w2 = [
        clamp(m_s + ds * 0.68 - in_n_t * bend2, 0.06, 0.94),
        clamp(m_t + dt * 0.68 + in_n_s * bend2, 0.06, 0.94),
    ];
    let [mouth_u, mouth_v] = orient_pt(m_s, m_t, swap);
    StraitSpec {
        edge: orient_edge(edge, swap),
        mouth_u,
        mouth_v,
        waypoints: vec![
            orient_pt(m_s, m_t, swap),
            orient_pt(w1[0], w1[1], swap),
            orient_pt(w2[0], w2[1], swap),
            orient_pt(inner_st[0], inner_st[1], swap),
        ],
        half_width,
        outer_gulf_radius,
    }
}

pub(super) fn make_island(s: f64, t: f64, length: f64, angle: f64, peak: f64, swap: bool) -> IslandSpec {
    let [cx, cy] = orient_pt(s, t, swap);
    let a = if swap { std::f64::consts::FRAC_PI_2 - angle } else { angle };
    IslandSpec { cx, cy, length, angle: a, peak }
}

pub(super) fn make_chain(s: f64, t: f64, angle: f64, curve: f64, count: usize, step_frac: f64, swap: bool) -> IslandChainSpec {
    let start = orient_pt(s, t, swap);
    let a = if swap { std::f64::consts::FRAC_PI_2 - angle } else { angle };
    IslandChainSpec { start, angle: a, curve: if swap { -curve } else { curve }, count, step_frac }
}

fn pick_archetype(roll: f64) -> MediterraneanArchetype {
    if roll < 0.24 {
        MediterraneanArchetype::ClassicalMultiBasin
    } else if roll < 0.44 {
        MediterraneanArchetype::TwinStraitChannel
    } else if roll < 0.62 {
        MediterraneanArchetype::ForkedBranchingSea
    } else if roll < 0.76 {
        MediterraneanArchetype::RiftTroughSea
    } else if roll < 0.88 {
        MediterraneanArchetype::WideMouthGulf
    } else {
        MediterraneanArchetype::LandlockedGreatSea
    }
}

/// Builds the seed's Mediterranean basin plan in canonical `(u, v)` space.
pub fn build_mediterranean_plan(span_x: f64, span_y: f64, rng: &mut Prng) -> MediterraneanPlan {
    let aspect = span_x / span_y.max(1e-6);
    let swap = if aspect < 0.88 {
        true
    } else if aspect > 1.14 {
        false
    } else {
        rng.next_unit() < 0.5
    };
    match pick_archetype(rng.next_unit()) {
        MediterraneanArchetype::ClassicalMultiBasin => plan_classical(rng, swap),
        MediterraneanArchetype::TwinStraitChannel => plan_twin_strait(rng, swap),
        MediterraneanArchetype::ForkedBranchingSea => plan_forked_branching(rng, swap),
        MediterraneanArchetype::RiftTroughSea => plan_rift_trough(rng, swap),
        MediterraneanArchetype::WideMouthGulf => plan_wide_mouth(rng, swap),
        MediterraneanArchetype::LandlockedGreatSea => plan_landlocked(rng, swap),
    }
}

impl MediterraneanPlan {
    /// Smooth-minimum normalized basin distance (`< 1.0` inside sea, `> 1.0` on surrounding land).
    pub fn eval_basin_sdf(&self, u: f64, v: f64) -> f64 {
        let mut d = f64::INFINITY;
        let k = 0.22;
        for lobe in &self.lobes {
            let du = u - lobe.cx;
            let dv = v - lobe.cy;
            let lu = (du * lobe.cos_a + dv * lobe.sin_a) / lobe.rx;
            let lv = (-du * lobe.sin_a + dv * lobe.cos_a) / lobe.ry;
            let dist = crate::math::len2(lu, lv);
            if d.is_infinite() {
                d = dist;
            } else {
                let h = clamp(0.5 + 0.5 * (dist - d) / k, 0.0, 1.0);
                d = dist * (1.0 - h) + d * h - k * h * (1.0 - h);
            }
        }
        d
    }

    /// True if any strait opens onto `edge`.
    pub fn has_strait_on(&self, edge: BasinEdge) -> bool {
        self.straits.iter().any(|s| s.edge == edge)
    }
}
