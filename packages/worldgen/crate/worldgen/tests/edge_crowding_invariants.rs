//! Systemic edge-crowding invariants for Issue #63 across all open-boundary templates,
//! multiple seeds, aspect ratios (landscape, square, portrait), rotations/flips, and
//! closed-boundary non-regression baselines.

use fmg_worldgen::core::{
    lon_lat_to_mercator_normalized, GeoBounds, LandmassTemplate as T, MapAspectId, RuralSiteKind,
    SettlementCountParam, TransportTechOverrides, WorldState,
};
use fmg_worldgen::gen::cultures::{count_adjacent_ocean_cells, score_cell_habitability};
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};

fn norm_uv(w: &WorldState, lon: f64, lat: f64) -> [f64; 2] {
    let b = &w.meta.bounds;
    let [nx0, ny0] = lon_lat_to_mercator_normalized(b.min_lon, b.min_lat);
    let [nx1, ny1] = lon_lat_to_mercator_normalized(b.max_lon, b.max_lat);
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    [((nx - nx0) / (nx1 - nx0)).clamp(0.0, 1.0), ((ny - ny0) / (ny1 - ny0)).clamp(0.0, 1.0)]
}

fn edge_dist(uv: [f64; 2]) -> f64 {
    uv[0].min(1.0 - uv[0]).min(uv[1]).min(1.0 - uv[1])
}

fn no_transport() -> TransportTechOverrides {
    TransportTechOverrides {
        rail: Some(false),
        airship: Some(false),
        teleportation: Some(false),
        ..Default::default()
    }
}

fn gen_world(params: GenerateWorldParams) -> WorldState {
    generate_world(&params, &mut |_, _| {})
}

#[derive(Default, Debug)]
struct EdgeCrowdingMetrics {
    tot_dry: usize,
    bnd_dry: usize,
    s5_dry: usize,
    tot_hab: usize,
    s5_hab: usize,
    tot_sett: usize,
    bnd_sett: usize,
    s2_sett: usize,
    s5_sett: usize,
    coastal_sett: usize,
    tot_rural: usize,
    bnd_rural: usize,
    s2_rural: usize,
    s5_rural: usize,
    fake_edge_saltworks: usize,
}

impl EdgeCrowdingMetrics {
    fn accumulate(&mut self, w: &WorldState) {
        let n = w.mesh.cell_count as usize;
        for c in 0..n {
            if w.cells.elevation_meters[c] < 0.0 || w.cells.waterbody_id[c] != -1 {
                continue;
            }
            self.tot_dry += 1;
            let uv = norm_uv(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64);
            let d = edge_dist(uv);
            if w.mesh.cell_boundary_flags[c] == 1 {
                self.bnd_dry += 1;
            }
            if d <= 0.05 {
                self.s5_dry += 1;
            }
            if score_cell_habitability(w, c) > 0.12 {
                self.tot_hab += 1;
                if d <= 0.05 {
                    self.s5_hab += 1;
                }
            }
        }
        for s in &w.settlements {
            self.tot_sett += 1;
            let c = s.cell_id as usize;
            if w.mesh.cell_boundary_flags[c] == 1 {
                self.bnd_sett += 1;
            }
            if count_adjacent_ocean_cells(w, c) > 0 {
                self.coastal_sett += 1;
            }
            let d = edge_dist(norm_uv(w, s.lon, s.lat));
            if d <= 0.02 {
                self.s2_sett += 1;
            }
            if d <= 0.05 {
                self.s5_sett += 1;
            }
        }
        for r in w.rural_sites.as_deref().unwrap_or(&[]) {
            self.tot_rural += 1;
            let c = r.cell_id as usize;
            if w.mesh.cell_boundary_flags[c] == 1 {
                self.bnd_rural += 1;
            }
            let d = edge_dist(norm_uv(w, r.lon, r.lat));
            if d <= 0.02 {
                self.s2_rural += 1;
            }
            if d <= 0.05 {
                self.s5_rural += 1;
            }
            if r.kind == RuralSiteKind::Saltworks && d < 0.01 && count_adjacent_ocean_cells(w, c) == 0 {
                self.fake_edge_saltworks += 1;
            }
        }
    }

    fn sett_strip5_ratio(&self) -> f64 {
        let s5_hab_frac = self.s5_hab as f64 / self.tot_hab.max(1) as f64;
        if s5_hab_frac < 0.01 {
            return 0.0;
        }
        (self.s5_sett as f64 / self.tot_sett.max(1) as f64) / s5_hab_frac
    }

    fn rural_strip5_ratio(&self) -> f64 {
        let s5_dry_frac = self.s5_dry as f64 / self.tot_dry.max(1) as f64;
        if s5_dry_frac < 0.01 {
            return 0.0;
        }
        (self.s5_rural as f64 / self.tot_rural.max(1) as f64) / s5_dry_frac
    }
}

fn assert_open_boundary_metrics(name: &str, m: &EdgeCrowdingMetrics, seed_count: usize, has_ocean_coast: bool) {
    let s5_ratio = m.sett_strip5_ratio();
    let r5_ratio = m.rural_strip5_ratio();
    println!(
        "[{name}] totSett={} bndSett={} s2Sett={} s5Sett={} (s5Ratio={s5_ratio:.2}x) coastal={} | totRural={} bndRural={} s2Rural={} s5Rural={} (r5Ratio={r5_ratio:.2}x)",
        m.tot_sett, m.bnd_sett, m.s2_sett, m.s5_sett, m.coastal_sett,
        m.tot_rural, m.bnd_rural, m.s2_rural, m.s5_rural
    );

    assert_eq!(m.bnd_sett, 0, "{name}: zero settlements allowed on clipped boundary ring");
    assert_eq!(m.bnd_rural, 0, "{name}: zero rural sites allowed on clipped boundary ring");
    assert_eq!(m.fake_edge_saltworks, 0, "{name}: zero saltworks snapped to fake map-frame edges");
    assert!(m.tot_sett >= seed_count * 60, "{name}: healthy total settlement count ({})", m.tot_sett);
    assert!(m.tot_rural >= seed_count * 60, "{name}: healthy total rural site count ({})", m.tot_rural);
    if has_ocean_coast {
        assert!(
            m.coastal_sett >= seed_count * 10,
            "{name}: preserve authentic coastal cities on genuine water coastlines (got {})",
            m.coastal_sett
        );
    }
    assert!(s5_ratio <= 1.15, "{name}: settlement 5% border-strip density ratio {s5_ratio:.2}x exceeds 1.15x");
    assert!(r5_ratio <= 1.15, "{name}: rural site 5% border-strip density ratio {r5_ratio:.2}x exceeds 1.15x");
    let s2_sett_frac = m.s2_sett as f64 / m.tot_sett.max(1) as f64;
    let s2_rural_frac = m.s2_rural as f64 / m.tot_rural.max(1) as f64;
    assert!(s2_sett_frac <= 0.025, "{name}: outer-2% settlement fraction {s2_sett_frac:.3} indicates edge beading");
    assert!(s2_rural_frac <= 0.025, "{name}: outer-2% rural fraction {s2_rural_frac:.3} indicates edge beading");
}

#[test]
fn open_boundary_templates_prevent_settlement_and_rural_edge_crowding() {
    let templates = [
        ("mediterranean", T::Mediterranean, true),
        ("inland-sea", T::InlandSea, true),
        ("peninsula", T::Peninsula, true),
        ("old-world", T::OldWorld, true),
        ("fractious", T::Fractious, true),
        ("isthmus", T::Isthmus, true),
        ("taklamakan", T::Taklamakan, false),
    ];
    let seeds = [7u32, 42, 101, 2026];

    for (name, tpl, has_ocean_coast) in templates {
        let mut m = EdgeCrowdingMetrics::default();
        for &seed in &seeds {
            let w = gen_world(GenerateWorldParams {
                world_seed: seed,
                target_cell_count: Some(8000),
                template: Some(tpl),
                aspect_preset: Some(MapAspectId::R16x9),
                transport_tech: Some(no_transport()),
                ..Default::default()
            });
            m.accumulate(&w);
        }
        assert_open_boundary_metrics(name, &m, seeds.len(), has_ocean_coast);
    }
}

#[test]
fn open_boundary_invariants_hold_across_aspect_ratios_and_rotations() {
    let square_bounds = GeoBounds { min_lon: -14.0, max_lon: 14.0, min_lat: 28.0, max_lat: 52.0 };
    let configs = [
        ("mediterranean-portrait", T::Mediterranean, Some(MapAspectId::R9x16), None, None, None),
        ("mediterranean-square", T::Mediterranean, None, Some(square_bounds.clone()), None, None),
        ("peninsula-portrait", T::Peninsula, Some(MapAspectId::R9x16), None, None, None),
        ("old-world-rotated-90", T::OldWorld, Some(MapAspectId::R16x9), None, Some(1.0), None),
        ("old-world-flipped-x", T::OldWorld, Some(MapAspectId::R16x9), None, None, Some(true)),
        ("isthmus-portrait", T::Isthmus, Some(MapAspectId::R9x16), None, None, None),
        ("fractious-square", T::Fractious, None, Some(square_bounds), None, None),
    ];

    for (label, tpl, aspect, bounds, rot, flip_x) in configs {
        let mut m = EdgeCrowdingMetrics::default();
        for &seed in &[11u32, 42] {
            let w = gen_world(GenerateWorldParams {
                world_seed: seed,
                target_cell_count: Some(6000),
                template: Some(tpl),
                aspect_preset: aspect,
                bounds: bounds.clone(),
                rotation_quarter_turns: rot,
                flip_horizontal: flip_x,
                transport_tech: Some(no_transport()),
                ..Default::default()
            });
            m.accumulate(&w);
        }
        let s5_ratio = m.sett_strip5_ratio();
        let r5_ratio = m.rural_strip5_ratio();
        println!(
            "[{label}] sett={} bnd={} s5Ratio={s5_ratio:.2}x | rural={} bnd={} r5Ratio={r5_ratio:.2}x",
            m.tot_sett, m.bnd_sett, m.tot_rural, m.bnd_rural
        );
        assert_eq!(m.bnd_sett, 0, "{label}: zero settlements on clipped boundary ring");
        assert_eq!(m.bnd_rural, 0, "{label}: zero rural sites on clipped boundary ring");
        assert!(s5_ratio <= 1.25, "{label}: settlement 5% strip ratio {s5_ratio:.2}x too high");
        assert!(r5_ratio <= 1.25, "{label}: rural 5% strip ratio {r5_ratio:.2}x too high");
    }
}

#[test]
fn closed_boundary_templates_and_explicit_counts_do_not_regress() {
    for (name, tpl) in [("continents", T::Continents), ("pangea", T::Pangea)] {
        let w = gen_world(GenerateWorldParams {
            world_seed: 2026,
            target_cell_count: Some(6000),
            template: Some(tpl),
            aspect_preset: Some(MapAspectId::R16x9),
            transport_tech: Some(no_transport()),
            ..Default::default()
        });
        let mut m = EdgeCrowdingMetrics::default();
        m.accumulate(&w);
        assert_eq!(m.bnd_sett, 0, "{name}: no boundary settlements");
        assert_eq!(m.bnd_rural, 0, "{name}: no boundary rural sites");
        assert!(m.tot_sett >= 80, "{name}: healthy settlement count ({})", m.tot_sett);
        assert!(m.coastal_sett >= 20, "{name}: authentic coastal cities preserved ({})", m.coastal_sett);
        assert!(m.tot_rural >= 80, "{name}: healthy rural count ({})", m.tot_rural);
    }

    // Explicit settlementCount must still be honored exactly on open-boundary templates.
    let w = gen_world(GenerateWorldParams {
        world_seed: 42,
        target_cell_count: Some(4000),
        template: Some(T::OldWorld),
        settlement_count: Some(SettlementCountParam::Count(50.0)),
        transport_tech: Some(no_transport()),
        ..Default::default()
    });
    assert_eq!(w.settlements.len(), 50);
    assert!(w.settlements.iter().all(|s| w.mesh.cell_boundary_flags[s.cell_id as usize] == 0));
}
