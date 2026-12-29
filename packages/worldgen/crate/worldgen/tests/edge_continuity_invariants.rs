//! Architectural edge-continuity, anti-collinearity, anti-empty-moat, and universal
//! `SeaRescale::Scale` elevation-continuity invariants for Issue #63 at shipped 32k resolution
//! and real `TEMPLATE_DEFAULT_MAP_WIDTH_KM`.

use fmg_worldgen::core::{
    haversine_meters, LandmassTemplate as T, MapAspectId, TransportTechOverrides, WorldState,
};
use fmg_worldgen::gen::cultures::{count_adjacent_ocean_cells, score_cell_habitability};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::collections::VecDeque;

fn no_transport() -> TransportTechOverrides {
    TransportTechOverrides {
        rail: Some(false),
        airship: Some(false),
        teleportation: Some(false),
        ..Default::default()
    }
}

fn gen_32k(tpl: T, seed: u32, map_width_km: f64) -> WorldState {
    generate_world(
        &GenerateWorldParams {
            world_seed: seed,
            target_cell_count: Some(32_000),
            template: Some(tpl),
            aspect_preset: Some(MapAspectId::R16x9),
            map_width_km: Some(map_width_km),
            polity_count: Some(8),
            transport_tech: Some(no_transport()),
            ..Default::default()
        },
        &mut |_, _| {},
    )
}

fn side_dists_km(w: &WorldState, lon: f64, lat: f64) -> [f64; 4] {
    let b = &w.meta.bounds;
    let r = w.meta.planet_radius_meters;
    [
        haversine_meters(b.min_lon, lat, lon, lat, r) / 1000.0,
        haversine_meters(lon, lat, b.max_lon, lat, r) / 1000.0,
        haversine_meters(lon, b.min_lat, lon, lat, r) / 1000.0,
        haversine_meters(lon, lat, lon, b.max_lat, r) / 1000.0,
    ]
}

fn bfs_hop_from_boundary(w: &WorldState) -> Vec<u16> {
    let n = w.mesh.cell_count as usize;
    let mut hop = vec![u16::MAX; n];
    let mut q = VecDeque::new();
    for c in 0..n {
        if w.mesh.cell_boundary_flags[c] == 1 {
            hop[c] = 0;
            q.push_back(c);
        }
    }
    while let Some(u) = q.pop_front() {
        let du = hop[u];
        if du >= 8 {
            continue;
        }
        let s = w.mesh.cell_neighbor_offsets[u] as usize;
        let e = w.mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let v = w.mesh.cell_neighbor_ids[i] as usize;
            if hop[v] == u16::MAX {
                hop[v] = du + 1;
                q.push_back(v);
            }
        }
    }
    hop
}

/// Counts dry lowland cells (`<80 m`) directly adjacent to a `250..550 m` cell with a `>250 m`
/// one-hop jump, plus dry cells in `[100, 400)` m — catches discontinuous `SeaRescale::Scale`
/// cliff walls and elevation voids on both open-boundary and closed-boundary templates.
fn count_rescale_cliffs_and_mid(w: &WorldState) -> (usize, usize) {
    let n = w.mesh.cell_count as usize;
    let (mut cliffs, mut mid_elev) = (0usize, 0usize);
    for c in 0..n {
        let el = w.cells.elevation_meters[c] as f64;
        if el < 0.0 || w.cells.waterbody_id[c] != -1 {
            continue;
        }
        if (100.0..400.0).contains(&el) {
            mid_elev += 1;
        }
        if el < 80.0 {
            let s = w.mesh.cell_neighbor_offsets[c] as usize;
            let e = w.mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = w.mesh.cell_neighbor_ids[i] as usize;
                let nel = w.cells.elevation_meters[nb] as f64;
                if nel > 250.0 && nel < 550.0 && (nel - el) > 250.0 {
                    cliffs += 1;
                    break;
                }
            }
        }
    }
    (cliffs, mid_elev)
}

struct SideAudit {
    side: &'static str,
    c0_30: usize,
    c30_60: usize,
    c60_200: usize,
    moat_ratio: f64,
    equal_plain: bool,
    hop1_sett: usize,
    hop1_exp: f64,
    hop1_hab: usize,
    outer12_cnt: usize,
    outer12_ratio: f64,
    worst12_cnt: usize,
    worst12_ratio: f64,
    worst12_d0: usize,
    worst12_local_ratio: f64,
}

struct SideCellStats {
    hop1_hab: usize,
    ref150_hab: usize,
    prime_0_60: usize,
    prime_60_200: usize,
    sc_0_60: f64,
    n_0_60: usize,
    sc_60_200: f64,
    n_60_200: usize,
    inland_hab_2km: [usize; 30],
    inland_hab_60_200: usize,
}

fn tally_side_cells(w: &WorldState, hops: &[u16], s: usize) -> SideCellStats {
    let mut st = SideCellStats {
        hop1_hab: 0, ref150_hab: 0, prime_0_60: 0, prime_60_200: 0,
        sc_0_60: 0.0, n_0_60: 0, sc_60_200: 0.0, n_60_200: 0,
        inland_hab_2km: [0; 30], inland_hab_60_200: 0,
    };
    for c in 0..w.mesh.cell_count as usize {
        if w.cells.waterbody_id[c] != -1 || w.cells.elevation_meters[c] < 0.0 {
            continue;
        }
        let sc = score_cell_habitability(w, c);
        if sc <= 0.12 {
            continue;
        }
        let d = side_dists_km(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64)[s];
        if hops[c] == 1 && d < 35.0 { st.hop1_hab += 1; }
        if d < 150.0 { st.ref150_hab += 1; }
        if d < 60.0 && hops[c] > 0 {
            st.sc_0_60 += sc;
            st.n_0_60 += 1;
            if sc >= 0.70 { st.prime_0_60 += 1; }
        } else if (60.0..200.0).contains(&d) {
            st.sc_60_200 += sc;
            st.n_60_200 += 1;
            if sc >= 0.70 { st.prime_60_200 += 1; }
        }
        if count_adjacent_ocean_cells(w, c) == 0 {
            if d < 60.0 { st.inland_hab_2km[((d / 2.0).floor() as usize).min(29)] += 1; }
            else if d < 200.0 { st.inland_hab_60_200 += 1; }
        }
    }
    st
}

fn audit_one_side(w: &WorldState, hops: &[u16], s: usize) -> SideAudit {
    let side = ["W", "E", "S", "N"][s];
    let cs = tally_side_cells(w, hops, s);
    let mut all_d = Vec::with_capacity(w.settlements.len());
    let mut inland_d = Vec::with_capacity(w.settlements.len());
    let (mut hop1_sett, mut ref150_sett) = (0usize, 0usize);
    for st in &w.settlements {
        let c = st.cell_id as usize;
        let d = side_dists_km(w, st.lon, st.lat)[s];
        all_d.push(d);
        if count_adjacent_ocean_cells(w, c) == 0 { inland_d.push(d); }
        if hops[c] == 1 && d < 35.0 { hop1_sett += 1; }
        if d < 150.0 { ref150_sett += 1; }
    }
    let c0_30 = all_d.iter().filter(|&&d| d < 30.0).count();
    let c30_60 = all_d.iter().filter(|&&d| (30.0..60.0).contains(&d)).count();
    let c60_200 = all_d.iter().filter(|&&d| (60.0..200.0).contains(&d)).count();
    let prime_ratio = if cs.prime_60_200 >= 200 { cs.prime_0_60 as f64 / cs.prime_60_200 as f64 } else { 0.0 };
    let mean_0_60 = if cs.n_0_60 > 0 { cs.sc_0_60 / cs.n_0_60 as f64 } else { 0.0 };
    let mean_60_200 = if cs.n_60_200 > 0 { cs.sc_60_200 / cs.n_60_200 as f64 } else { 0.0 };
    let equal_plain = c60_200 >= 25 && cs.prime_0_60 >= 250 && prime_ratio > 0.25 && mean_0_60 >= mean_60_200 * 0.88;
    let moat_ratio = if c60_200 >= 12 && cs.prime_0_60 >= 250 && prime_ratio > 0.25 {
        ((c0_30 + c30_60) as f64 / c60_200 as f64) / prime_ratio
    } else {
        1.0
    };
    let hop1_exp = if cs.ref150_hab > 0 { ref150_sett as f64 * (cs.hop1_hab as f64 / cs.ref150_hab as f64) } else { 0.0 };
    let (outer12_cnt, outer12_ratio, _, _) =
        worst_12km_inland_strip(&inland_d, &cs.inland_hab_2km, cs.inland_hab_60_200, 12);
    let (worst12_cnt, worst12_ratio, worst12_d0, worst12_local_ratio) =
        worst_12km_inland_strip(&inland_d, &cs.inland_hab_2km, cs.inland_hab_60_200, 36);
    SideAudit {
        side, c0_30, c30_60, c60_200, moat_ratio, equal_plain,
        hop1_sett, hop1_exp, hop1_hab: cs.hop1_hab, outer12_cnt, outer12_ratio,
        worst12_cnt, worst12_ratio, worst12_d0, worst12_local_ratio,
    }
}

/// Scans sliding 12 km strips across `0..=max_d0` (step `2 km`) for inland settlements,
/// normalizing against BOTH the `60..200 km` inland habitable-cell density AND the side's own
/// `0..60 km` density.
fn worst_12km_inland_strip(ds: &[f64], hab_2km: &[usize; 30], hab_60_200: usize, max_d0: usize) -> (usize, f64, usize, f64) {
    let ref60 = ds.iter().filter(|&&d| (60.0..200.0).contains(&d)).count();
    let local_0_60 = ds.iter().filter(|&&d| d < 60.0).count();
    let local_per12 = (local_0_60 as f64 / 50.0) * 12.0;
    let mut best = (0usize, 0.0f64, 0usize, 0.0f64);
    for d0 in (0..=max_d0).step_by(2) {
        let cnt = ds.iter().filter(|&&d| d >= d0 as f64 && d < (d0 + 12) as f64).count();
        if cnt < 8 {
            continue;
        }
        let strip_hab: usize = hab_2km[d0 / 2..(d0 / 2 + 6)].iter().sum();
        let exp_ref = if hab_60_200 >= 100 && ref60 >= 4 {
            ref60 as f64 * (strip_hab as f64 / hab_60_200 as f64)
        } else {
            (ref60 as f64 / 140.0) * 12.0
        };
        let ratio = if exp_ref > 0.25 { cnt as f64 / exp_ref } else { 0.0 };
        let local_ratio = if local_per12 > 0.25 { cnt as f64 / local_per12 } else { 0.0 };
        if ratio > best.1 {
            best = (cnt, ratio, d0, local_ratio);
        }
    }
    best
}

fn assert_open_world_edge_continuity(label: &str, tpl: T, seed: u32, wkm: f64) -> Vec<String> {
    let w = gen_32k(tpl, seed, wkm);
    let hops = bfs_hop_from_boundary(&w);
    let (cliffs, mid_elev) = count_rescale_cliffs_and_mid(&w);
    let bnd_sett = w.settlements.iter().filter(|s| w.mesh.cell_boundary_flags[s.cell_id as usize] == 1).count();
    assert_eq!(bnd_sett, 0, "{label}: zero settlements allowed on clipped hop=0 frame");
    assert!(cliffs <= 140, "{label}: SeaRescale cliff regression ({cliffs} cliff cells > 140)");
    assert!(mid_elev >= 400, "{label}: 100..400m elevation void regression (only {mid_elev} cells)");

    let mut summary = Vec::new();
    let mut failures = Vec::new();
    for s in 0..4 {
        let a = audit_one_side(&w, &hops, s);
        if a.c60_200 >= 8 {
            summary.push(format!(
                "{}:0-30={} 30-60={} 60-200={} moat={:.2}x h1={}/{:.1} w12={}/{:.2}x(loc={:.2}x)@{}",
                a.side, a.c0_30, a.c30_60, a.c60_200, a.moat_ratio,
                a.hop1_sett, a.hop1_exp, a.worst12_cnt, a.worst12_ratio, a.worst12_local_ratio, a.worst12_d0
            ));
        }
        if a.outer12_cnt >= 8 && a.outer12_ratio > 1.90 {
            failures.push(format!(
                "{label} side {}: outer 0..24km 12km strip has {} settlements ({:.2}x > 1.90x)",
                a.side, a.outer12_cnt, a.outer12_ratio
            ));
        }
        if a.worst12_cnt >= 9 && a.worst12_ratio > 2.60 && a.worst12_local_ratio > 2.10 {
            failures.push(format!(
                "{label} side {}: inland 12km strip @{}..{}km has {} settlements ({:.2}x of 60..200km, {:.2}x of 0..60km)",
                a.side, a.worst12_d0, a.worst12_d0 + 12, a.worst12_cnt, a.worst12_ratio, a.worst12_local_ratio
            ));
        }
        if a.hop1_hab >= 40 && a.hop1_exp >= 4.0 {
            let h1_r = a.hop1_sett as f64 / a.hop1_exp;
            if h1_r > 1.85 {
                failures.push(format!(
                    "{label} side {}: hop=1 picket fence {}/{:.1} ({h1_r:.2}x > 1.85x)",
                    a.side, a.hop1_sett, a.hop1_exp
                ));
            }
        }
        if a.equal_plain && a.moat_ratio < 0.52 {
            failures.push(format!(
                "{label} side {}: empty border moat 0-60km={} vs 60-200km={} (prime-norm {:.2}x < 0.52x)",
                a.side, a.c0_30 + a.c30_60, a.c60_200, a.moat_ratio
            ));
        }
    }
    println!("[{label}] sett={} cliffs={cliffs} mid={mid_elev} | {}", w.settlements.len(), summary.join(" | "));
    failures
}

#[test]
fn open_boundary_32k_per_side_edge_continuity_across_20_seeds() {
    let cases: [(&str, T, u32, f64); 20] = [
        ("med-847939", T::Mediterranean, 847939, 3_600.0),
        ("med-782171", T::Mediterranean, 782171, 3_600.0),
        ("med-123456", T::Mediterranean, 123456, 3_600.0),
        ("med-909090", T::Mediterranean, 909090, 3_600.0),
        ("ow-847939", T::OldWorld, 847939, 2_800.0),
        ("ow-314159", T::OldWorld, 314159, 2_800.0),
        ("ow-58213", T::OldWorld, 58213, 2_800.0),
        ("ow-555555", T::OldWorld, 555555, 2_800.0),
        ("frac-847939", T::Fractious, 847939, 4_800.0),
        ("frac-271828", T::Fractious, 271828, 4_800.0),
        ("frac-135791", T::Fractious, 135791, 4_800.0),
        ("ist-424242", T::Isthmus, 424242, 1_800.0),
        ("ist-847939", T::Isthmus, 847939, 1_800.0),
        ("ist-604918", T::Isthmus, 604918, 1_800.0),
        ("tak-777001", T::Taklamakan, 777001, 2_200.0),
        ("tak-847939", T::Taklamakan, 847939, 2_200.0),
        ("tak-246810", T::Taklamakan, 246810, 2_200.0),
        ("pen-418273", T::Peninsula, 418273, 1_800.0),
        ("pen-847939", T::Peninsula, 847939, 1_800.0),
        ("pen-991122", T::Peninsula, 991122, 1_800.0),
    ];
    let mut all_failures = Vec::new();
    for (label, tpl, seed, wkm) in cases {
        all_failures.extend(assert_open_world_edge_continuity(label, tpl, seed, wkm));
    }
    assert!(all_failures.is_empty(), "Edge continuity failures:\n{}", all_failures.join("\n"));
}

#[test]
fn closed_boundary_32k_sea_rescale_has_zero_cliff_wall_regression() {
    let cases: [(&str, T, u32, f64, usize); 4] = [
        ("shattered-31337", T::Shattered, 31337, 4_000.0, 120),
        ("pangea-101", T::Pangea, 101, 9_600.0, 60),
        ("continents-2026", T::Continents, 2026, 6_400.0, 100),
        ("continents-31337", T::Continents, 31337, 6_400.0, 120),
    ];
    for (label, tpl, seed, wkm, max_cliffs) in cases {
        let w = gen_32k(tpl, seed, wkm);
        let (cliffs, mid_elev) = count_rescale_cliffs_and_mid(&w);
        println!("[closed {label}] cliffs={cliffs} (max {max_cliffs}) mid100_400={mid_elev}");
        assert!(cliffs <= max_cliffs, "{label}: closed-boundary SeaRescale cliff wall ({cliffs} > {max_cliffs})");
        assert!(mid_elev >= 400, "{label}: closed-boundary 100..400m elevation void (only {mid_elev} cells)");
    }
}
