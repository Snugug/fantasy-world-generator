//! Six distinct Mediterranean / enclosed-sea macro-basin archetype builders (#60).
//!
//! Each builder produces a structurally distinct sea geometry, strait layout, peninsula array,
//! and island architecture in major/minor `(s, t)` space before orientation mapping.

use super::build_warp_grid::clamp;
use super::mediterranean_plan::{
    make_chain, make_island, make_lobe, make_peninsula, make_strait, BasinEdge, MediterraneanArchetype,
    MediterraneanPlan,
};
use crate::core::Prng;

/// Classical real-Mediterranean-like multi-basin sea with optional side gulf, narrow gateway
/// strait, bold inward peninsulas (Italy/Balkans/Anatolia/Maghreb scale), and major islands.
pub(super) fn plan_classical(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let arch_bow = rng.range(-0.08, 0.08);
    let w_t = clamp(0.49 + arch_bow + rng.range(-0.04, 0.04), 0.38, 0.62);
    let c_t = clamp(0.50 - arch_bow * 0.6 + rng.range(-0.04, 0.04), 0.39, 0.61);
    let e_t = clamp(0.48 + arch_bow * 0.8 + rng.range(-0.05, 0.05), 0.37, 0.63);
    let mut lobes = vec![
        make_lobe(rng.range(0.26, 0.33), w_t, rng.range(0.17, 0.21), rng.range(0.15, 0.20), rng.range(-0.35, 0.35), 1.0, swap),
        make_lobe(rng.range(0.48, 0.55), c_t, rng.range(0.17, 0.22), rng.range(0.15, 0.21), rng.range(-0.35, 0.35), 1.05, swap),
        make_lobe(rng.range(0.70, 0.77), e_t, rng.range(0.16, 0.21), rng.range(0.14, 0.19), rng.range(-0.40, 0.40), 1.0, swap),
    ];
    if rng.next_unit() < 0.75 {
        let arm_s = rng.range(0.48, 0.74);
        let arm_t = if rng.next_unit() < 0.7 { rng.range(0.67, 0.75) } else { rng.range(0.25, 0.33) };
        lobes.push(make_lobe(arm_s, arm_t, rng.range(0.10, 0.15), rng.range(0.11, 0.15), rng.range(-0.55, 0.55), 0.9, swap));
    }
    let strait = if rng.next_unit() < 0.28 {
        let edge = if rng.next_unit() < 0.5 { BasinEdge::South } else { BasinEdge::North };
        let ms = rng.range(0.24, 0.44);
        make_strait(edge, ms, [ms + rng.range(-0.04, 0.06), w_t], rng.range(0.032, 0.048), rng.range(0.10, 0.15), rng, swap)
    } else {
        make_strait(BasinEdge::West, w_t + rng.range(-0.08, 0.08), [0.30, w_t], rng.range(0.030, 0.046), rng.range(0.10, 0.15), rng, swap)
    };
    let peninsulas = vec![
        make_peninsula([rng.range(0.36, 0.44), 0.88], [rng.range(0.41, 0.48), 0.67], [rng.range(0.44, 0.52), clamp(c_t + 0.04, 0.48, 0.62)], 0.068, 0.030, rng.range(36.0, 44.0), swap),
        make_peninsula([rng.range(0.60, 0.68), 0.88], [rng.range(0.58, 0.65), 0.68], [rng.range(0.56, 0.63), clamp(e_t + 0.06, 0.50, 0.64)], 0.072, 0.032, rng.range(36.0, 44.0), swap),
        make_peninsula([0.92, rng.range(0.54, 0.68)], [0.80, rng.range(0.52, 0.64)], [rng.range(0.71, 0.77), clamp(e_t + 0.03, 0.46, 0.62)], 0.075, 0.036, rng.range(35.0, 43.0), swap),
        make_peninsula([rng.range(0.32, 0.46), 0.12], [rng.range(0.36, 0.48), 0.27], [rng.range(0.38, 0.50), clamp(c_t - 0.12, 0.30, 0.44)], 0.065, 0.028, rng.range(34.0, 42.0), swap),
    ];
    let major_islands = vec![
        make_island(rng.range(0.30, 0.38), clamp(w_t - 0.03, 0.36, 0.60), rng.range(0.042, 0.065), rng.range(-0.6, 0.6), rng.range(38.0, 46.0), swap),
        make_island(rng.range(0.52, 0.60), clamp(c_t - 0.04, 0.35, 0.58), rng.range(0.044, 0.068), rng.range(-0.5, 0.5), rng.range(38.0, 46.0), swap),
        make_island(rng.range(0.68, 0.76), clamp(e_t - 0.05, 0.35, 0.56), rng.range(0.040, 0.062), rng.range(-0.4, 0.4), rng.range(37.0, 45.0), swap),
    ];
    let island_chains = vec![
        make_chain(rng.range(0.56, 0.66), clamp(e_t + 0.02, 0.40, 0.60), rng.range(-0.6, 0.6), rng.range(-0.28, 0.28), rng.int(4.0, 6.0) as usize, 0.068, swap),
        make_chain(rng.range(0.24, 0.34), clamp(w_t + 0.03, 0.40, 0.62), rng.range(-0.5, 0.5), rng.range(-0.26, 0.26), rng.int(3.0, 5.0) as usize, 0.065, swap),
    ];
    MediterraneanPlan {
        archetype: MediterraneanArchetype::ClassicalMultiBasin,
        portrait_swap: swap,
        lobes,
        straits: vec![strait],
        peninsulas,
        major_islands,
        island_chains,
    }
}

/// Semi-enclosed sea with two oceanic gateways (opposite W+E or orthogonal L-shaped W+S).
pub(super) fn plan_twin_strait(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let l_shaped = rng.next_unit() < 0.45;
    let lobes = if l_shaped {
        vec![
            make_lobe(rng.range(0.28, 0.36), rng.range(0.52, 0.62), 0.19, 0.17, rng.range(-0.3, 0.3), 1.0, swap),
            make_lobe(rng.range(0.52, 0.62), rng.range(0.52, 0.62), 0.20, 0.17, rng.range(-0.4, 0.4), 1.05, swap),
            make_lobe(rng.range(0.56, 0.66), rng.range(0.30, 0.40), 0.17, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
        ]
    } else {
        let mid_t = rng.range(0.44, 0.56);
        vec![
            make_lobe(rng.range(0.26, 0.34), clamp(mid_t + rng.range(-0.08, 0.08), 0.36, 0.64), 0.19, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
            make_lobe(0.50, mid_t, 0.21, 0.19, rng.range(-0.3, 0.3), 1.05, swap),
            make_lobe(rng.range(0.66, 0.74), clamp(mid_t + rng.range(-0.08, 0.08), 0.36, 0.64), 0.19, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
        ]
    };
    let straits = if l_shaped {
        vec![
            make_strait(BasinEdge::West, rng.range(0.46, 0.66), [0.30, 0.56], rng.range(0.034, 0.052), rng.range(0.11, 0.16), rng, swap),
            make_strait(BasinEdge::South, rng.range(0.52, 0.70), [0.60, 0.34], rng.range(0.044, 0.072), rng.range(0.12, 0.18), rng, swap),
        ]
    } else {
        vec![
            make_strait(BasinEdge::West, rng.range(0.34, 0.66), [0.28, 0.50], rng.range(0.032, 0.052), rng.range(0.10, 0.16), rng, swap),
            make_strait(BasinEdge::East, rng.range(0.34, 0.66), [0.72, 0.50], rng.range(0.048, 0.078), rng.range(0.12, 0.18), rng, swap),
        ]
    };
    let peninsulas = vec![
        make_peninsula([rng.range(0.42, 0.54), 0.89], [rng.range(0.44, 0.56), 0.70], [rng.range(0.44, 0.58), 0.57], 0.072, 0.032, rng.range(36.0, 44.0), swap),
        make_peninsula([rng.range(0.28, 0.40), 0.11], [rng.range(0.32, 0.44), 0.28], [rng.range(0.36, 0.46), 0.41], 0.068, 0.030, rng.range(35.0, 43.0), swap),
        make_peninsula([0.90, rng.range(0.68, 0.80)], [0.76, rng.range(0.64, 0.74)], [0.68, rng.range(0.58, 0.68)], 0.066, 0.030, rng.range(35.0, 42.0), swap),
    ];
    let major_islands = vec![
        make_island(rng.range(0.44, 0.56), rng.range(0.44, 0.56), rng.range(0.045, 0.068), rng.range(-0.7, 0.7), rng.range(38.0, 46.0), swap),
        make_island(rng.range(0.60, 0.70), rng.range(0.42, 0.54), rng.range(0.038, 0.058), rng.range(-0.7, 0.7), rng.range(37.0, 45.0), swap),
    ];
    let island_chains = vec![
        make_chain(rng.range(0.30, 0.40), rng.range(0.46, 0.58), rng.range(-0.4, 0.4), rng.range(-0.25, 0.25), rng.int(4.0, 6.0) as usize, 0.070, swap),
        make_chain(rng.range(0.52, 0.64), rng.range(0.36, 0.48), rng.range(-0.8, 0.8), rng.range(-0.25, 0.25), rng.int(3.0, 5.0) as usize, 0.068, swap),
    ];
    MediterraneanPlan {
        archetype: MediterraneanArchetype::TwinStraitChannel,
        portrait_swap: swap,
        lobes,
        straits,
        peninsulas,
        major_islands,
        island_chains,
    }
}

/// Y-shaped or trident branching sea around a massive central dividing peninsula (Baltic style).
pub(super) fn plan_forked_branching(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let trunk_t = rng.range(0.45, 0.55);
    let mut lobes = vec![
        make_lobe(rng.range(0.30, 0.38), trunk_t, rng.range(0.18, 0.22), rng.range(0.17, 0.21), rng.range(-0.25, 0.25), 1.05, swap),
        make_lobe(rng.range(0.58, 0.68), rng.range(0.66, 0.74), rng.range(0.20, 0.24), rng.range(0.12, 0.15), rng.range(0.32, 0.62), 1.0, swap),
        make_lobe(rng.range(0.58, 0.70), rng.range(0.26, 0.34), rng.range(0.20, 0.24), rng.range(0.12, 0.15), rng.range(-0.62, -0.32), 1.0, swap),
    ];
    if rng.next_unit() < 0.55 {
        lobes.push(make_lobe(rng.range(0.36, 0.48), rng.range(0.68, 0.76), 0.11, 0.13, rng.range(0.1, 0.5), 0.9, swap));
    }
    let strait = if rng.next_unit() < 0.40 {
        make_strait(BasinEdge::South, rng.range(0.24, 0.38), [0.34, trunk_t], rng.range(0.038, 0.068), rng.range(0.11, 0.17), rng, swap)
    } else {
        make_strait(BasinEdge::West, trunk_t + rng.range(-0.10, 0.10), [0.32, trunk_t], rng.range(0.036, 0.066), rng.range(0.11, 0.17), rng, swap)
    };
    let peninsulas = vec![
        make_peninsula([0.93, 0.50 + rng.range(-0.06, 0.06)], [0.74, 0.50 + rng.range(-0.05, 0.05)], [rng.range(0.54, 0.62), trunk_t + rng.range(-0.04, 0.04)], 0.095, 0.042, rng.range(38.0, 46.0), swap),
        make_peninsula([rng.range(0.24, 0.36), 0.89], [rng.range(0.30, 0.42), 0.72], [rng.range(0.36, 0.46), 0.60], 0.062, 0.028, rng.range(35.0, 42.0), swap),
        make_peninsula([rng.range(0.36, 0.48), 0.11], [rng.range(0.40, 0.50), 0.26], [rng.range(0.44, 0.54), 0.38], 0.062, 0.028, rng.range(35.0, 42.0), swap),
    ];
    let major_islands = vec![
        make_island(rng.range(0.34, 0.44), trunk_t + rng.range(-0.05, 0.05), rng.range(0.042, 0.064), rng.range(-0.8, 0.8), rng.range(38.0, 46.0), swap),
        make_island(rng.range(0.56, 0.66), rng.range(0.65, 0.73), rng.range(0.036, 0.054), rng.range(0.2, 0.7), rng.range(36.0, 44.0), swap),
    ];
    let island_chains = vec![
        make_chain(rng.range(0.44, 0.54), rng.range(0.56, 0.66), rng.range(0.2, 0.7), rng.range(-0.24, 0.24), rng.int(4.0, 6.0) as usize, 0.064, swap),
        make_chain(rng.range(0.46, 0.58), rng.range(0.28, 0.38), rng.range(-0.7, -0.2), rng.range(-0.24, 0.24), rng.int(3.0, 5.0) as usize, 0.064, swap),
    ];
    MediterraneanPlan {
        archetype: MediterraneanArchetype::ForkedBranchingSea,
        portrait_swap: swap,
        lobes,
        straits: vec![strait],
        peninsulas,
        major_islands,
        island_chains,
    }
}

/// Diagonal tectonic rift-trough inland sea with optional twin Suez/Aqaba-style inner tips.
pub(super) fn plan_rift_trough(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let bow = rng.range(-0.08, 0.08);
    let mut lobes = vec![
        make_lobe(0.26, 0.26 + bow * 0.4, 0.19, 0.15, 0.68, 1.0, swap),
        make_lobe(0.48, 0.48 + bow, 0.21, 0.16, 0.66, 1.05, swap),
        make_lobe(0.68, 0.68 + bow * 0.4, 0.19, 0.15, 0.64, 1.0, swap),
    ];
    if rng.next_unit() < 0.70 {
        lobes.push(make_lobe(0.62, 0.80, 0.12, 0.08, 1.05, 0.9, swap));
        lobes.push(make_lobe(0.79, 0.64, 0.12, 0.08, 0.28, 0.9, swap));
    }
    let exit_edge = if rng.next_unit() < 0.5 { BasinEdge::South } else { BasinEdge::West };
    let mut straits = vec![make_strait(
        exit_edge,
        rng.range(0.18, 0.30),
        [0.26, 0.26 + bow * 0.4],
        rng.range(0.032, 0.056),
        rng.range(0.10, 0.16),
        rng,
        swap,
    )];
    if rng.next_unit() < 0.25 {
        let far_edge = if exit_edge == BasinEdge::South { BasinEdge::North } else { BasinEdge::East };
        straits.push(make_strait(far_edge, rng.range(0.68, 0.82), [0.68, 0.68], rng.range(0.030, 0.046), rng.range(0.09, 0.14), rng, swap));
    }
    let peninsulas = vec![
        make_peninsula([0.84, 0.86], [0.76, 0.78], [0.70, 0.72], 0.068, 0.028, rng.range(37.0, 45.0), swap),
        make_peninsula([0.28, 0.74], [0.36, 0.62], [0.42, 0.56], 0.064, 0.028, rng.range(36.0, 44.0), swap),
        make_peninsula([0.74, 0.26], [0.64, 0.38], [0.57, 0.44], 0.064, 0.028, rng.range(36.0, 44.0), swap),
    ];
    let major_islands = vec![
        make_island(0.46, 0.47 + bow, rng.range(0.038, 0.058), 0.66, rng.range(38.0, 46.0), swap),
        make_island(0.62, 0.63 + bow * 0.6, rng.range(0.034, 0.052), 0.64, rng.range(37.0, 45.0), swap),
    ];
    let island_chains = vec![
        make_chain(0.32, 0.33, 0.66, rng.range(-0.18, 0.18), rng.int(4.0, 6.0) as usize, 0.072, swap),
        make_chain(0.56, 0.58, 0.64, rng.range(-0.22, 0.22), rng.int(3.0, 5.0) as usize, 0.068, swap),
    ];
    MediterraneanPlan {
        archetype: MediterraneanArchetype::RiftTroughSea,
        portrait_swap: swap,
        lobes,
        straits,
        peninsulas,
        major_islands,
        island_chains,
    }
}

/// Three-sided broad sea framed across its wide mouth by pincer peninsulas and a barrier island arc.
pub(super) fn plan_wide_mouth(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let south_open = rng.next_unit() < 0.35;
    let lobes = if south_open {
        vec![
            make_lobe(0.50, 0.34, 0.26, 0.20, rng.range(-0.2, 0.2), 1.0, swap),
            make_lobe(0.36, 0.58, 0.20, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
            make_lobe(0.64, 0.58, 0.20, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
        ]
    } else {
        vec![
            make_lobe(0.32, 0.50, 0.22, 0.25, rng.range(-0.2, 0.2), 1.0, swap),
            make_lobe(0.56, 0.60, 0.21, 0.18, rng.range(-0.3, 0.3), 1.05, swap),
            make_lobe(0.58, 0.38, 0.21, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
        ]
    };
    let strait = if south_open {
        make_strait(BasinEdge::South, rng.range(0.44, 0.56), [0.50, 0.34], rng.range(0.105, 0.145), rng.range(0.18, 0.24), rng, swap)
    } else {
        make_strait(BasinEdge::West, rng.range(0.44, 0.56), [0.32, 0.50], rng.range(0.105, 0.145), rng.range(0.18, 0.24), rng, swap)
    };
    let (peninsulas, major_islands, island_chains) = if south_open {
        (
            vec![
                make_peninsula([0.14, 0.24], [0.24, 0.20], [0.32, 0.18], 0.068, 0.032, rng.range(36.0, 44.0), swap),
                make_peninsula([0.86, 0.24], [0.76, 0.20], [0.68, 0.18], 0.068, 0.032, rng.range(36.0, 44.0), swap),
                make_peninsula([0.50, 0.89], [0.50 + rng.range(-0.05, 0.05), 0.72], [0.50 + rng.range(-0.06, 0.06), 0.56], 0.072, 0.032, rng.range(36.0, 44.0), swap),
            ],
            vec![make_island(0.38, 0.42, 0.052, 0.3, 41.0, swap), make_island(0.62, 0.46, 0.050, -0.4, 41.0, swap)],
            vec![make_chain(0.35, 0.20, 0.0, 0.12, 4, 0.075, swap), make_chain(0.44, 0.56, 0.2, -0.24, 4, 0.068, swap)],
        )
    } else {
        (
            vec![
                make_peninsula([0.24, 0.88], [0.20, 0.76], [0.18, 0.67], 0.068, 0.032, rng.range(36.0, 44.0), swap),
                make_peninsula([0.24, 0.12], [0.20, 0.24], [0.18, 0.33], 0.068, 0.032, rng.range(36.0, 44.0), swap),
                make_peninsula([0.91, 0.50 + rng.range(-0.06, 0.06)], [0.74, 0.50], [0.60, 0.50 + rng.range(-0.05, 0.05)], 0.075, 0.034, rng.range(36.0, 44.0), swap),
            ],
            vec![make_island(0.46, 0.58, 0.054, -0.3, 41.0, swap), make_island(0.52, 0.38, 0.052, 0.4, 41.0, swap)],
            vec![make_chain(0.20, 0.36, std::f64::consts::FRAC_PI_2, -0.14, 4, 0.075, swap), make_chain(0.44, 0.46, -0.25, 0.25, 4, 0.068, swap)],
        )
    };
    MediterraneanPlan {
        archetype: MediterraneanArchetype::WideMouthGulf,
        portrait_swap: swap,
        lobes,
        straits: vec![strait],
        peninsulas,
        major_islands,
        island_chains,
    }
}

/// Fully land-ringed multi-basin great inland sea with zero oceanic border breach.
pub(super) fn plan_landlocked(rng: &mut Prng, swap: bool) -> MediterraneanPlan {
    let s_curve = rng.next_unit() < 0.5;
    let lobes = if s_curve {
        vec![
            make_lobe(rng.range(0.28, 0.35), rng.range(0.36, 0.44), 0.18, 0.17, rng.range(-0.4, 0.4), 1.0, swap),
            make_lobe(0.50, 0.50, 0.20, 0.18, rng.range(-0.4, 0.4), 1.05, swap),
            make_lobe(rng.range(0.65, 0.72), rng.range(0.56, 0.64), 0.18, 0.17, rng.range(-0.4, 0.4), 1.0, swap),
        ]
    } else {
        vec![
            make_lobe(rng.range(0.32, 0.40), 0.48, 0.22, 0.21, rng.range(-0.3, 0.3), 1.05, swap),
            make_lobe(rng.range(0.60, 0.68), rng.range(0.52, 0.60), 0.19, 0.18, rng.range(-0.3, 0.3), 1.0, swap),
            make_lobe(rng.range(0.52, 0.64), rng.range(0.30, 0.38), 0.15, 0.13, rng.range(-0.4, 0.4), 0.95, swap),
        ]
    };
    let peninsulas = vec![
        make_peninsula([rng.range(0.42, 0.54), 0.87], [rng.range(0.45, 0.55), 0.70], [rng.range(0.46, 0.56), 0.57], 0.072, 0.032, rng.range(37.0, 45.0), swap),
        make_peninsula([rng.range(0.44, 0.56), 0.13], [rng.range(0.42, 0.54), 0.29], [rng.range(0.40, 0.52), 0.41], 0.070, 0.030, rng.range(36.0, 44.0), swap),
        make_peninsula([0.89, rng.range(0.38, 0.52)], [0.76, rng.range(0.42, 0.52)], [0.68, rng.range(0.44, 0.54)], 0.068, 0.030, rng.range(36.0, 44.0), swap),
    ];
    let major_islands = vec![
        make_island(rng.range(0.32, 0.40), rng.range(0.42, 0.54), rng.range(0.044, 0.066), rng.range(-0.6, 0.6), rng.range(39.0, 46.0), swap),
        make_island(rng.range(0.58, 0.66), rng.range(0.50, 0.62), rng.range(0.042, 0.062), rng.range(-0.6, 0.6), rng.range(38.0, 45.0), swap),
    ];
    let island_chains = vec![
        make_chain(rng.range(0.44, 0.56), rng.range(0.42, 0.54), rng.range(-0.5, 0.5), rng.range(-0.26, 0.26), rng.int(4.0, 6.0) as usize, 0.068, swap),
        make_chain(rng.range(0.28, 0.38), rng.range(0.44, 0.56), rng.range(-0.6, 0.6), rng.range(-0.26, 0.26), rng.int(3.0, 5.0) as usize, 0.066, swap),
    ];
    MediterraneanPlan {
        archetype: MediterraneanArchetype::LandlockedGreatSea,
        portrait_swap: swap,
        lobes,
        straits: Vec::new(),
        peninsulas,
        major_islands,
        island_chains,
    }
}
