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
    s2_dry: usize,
    s5_dry: usize,
    tot_hab: usize,
    s2_hab: usize,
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
            let d = edge_dist(norm_uv(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64));
            if w.mesh.cell_boundary_flags[c] == 1 {
                self.bnd_dry += 1;
            }
            if d <= 0.02 {
                self.s2_dry += 1;
            }
            if d <= 0.05 {
                self.s5_dry += 1;
            }
            if score_cell_habitability(w, c) > 0.12 {
                self.tot_hab += 1;
                if d <= 0.02 {
                    self.s2_hab += 1;
                }
                if d <= 0.05 {
                    self.s5_hab += 1;
                }
            }
        }
        self.accumulate_sites(w);
    }

    fn accumulate_sites(&mut self, w: &WorldState) {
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

    fn ratio(in_band: usize, tot_items: usize, base_in_band: usize, tot_base: usize) -> f64 {
        let base_frac = base_in_band as f64 / tot_base.max(1) as f64;
        if base_frac < 0.005 {
            return 0.0;
        }
        (in_band as f64 / tot_items.max(1) as f64) / base_frac
    }

    fn sett_strip2_ratio(&self) -> f64 {
        Self::ratio(self.s2_sett, self.tot_sett, self.s2_hab, self.tot_hab)
    }

    fn rural_strip2_ratio(&self) -> f64 {
        Self::ratio(self.s2_rural, self.tot_rural, self.s2_dry, self.tot_dry)
    }

    fn sett_strip5_ratio(&self) -> f64 {
        Self::ratio(self.s5_sett, self.tot_sett, self.s5_hab, self.tot_hab)
    }

    fn rural_strip5_ratio(&self) -> f64 {
        Self::ratio(self.s5_rural, self.tot_rural, self.s5_dry, self.tot_dry)
    }
}

fn assert_open_boundary_metrics(name: &str, m: &EdgeCrowdingMetrics, seed_count: usize, has_ocean_coast: bool) {
    let s2_ratio = m.sett_strip2_ratio();
    let r2_ratio = m.rural_strip2_ratio();
    let s5_ratio = m.sett_strip5_ratio();
    let r5_ratio = m.rural_strip5_ratio();
    println!(
        "[{name}] totSett={} bndSett={} s2Ratio={s2_ratio:.2}x s5Ratio={s5_ratio:.2}x coastal={} | totRural={} bndRural={} r2Ratio={r2_ratio:.2}x r5Ratio={r5_ratio:.2}x",
        m.tot_sett, m.bnd_sett, m.coastal_sett, m.tot_rural, m.bnd_rural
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
    assert!(s2_ratio <= 1.05, "{name}: outer-2% settlement density ratio {s2_ratio:.2}x exceeds 1.05x");
    assert!(r2_ratio <= 1.05, "{name}: outer-2% rural density ratio {r2_ratio:.2}x exceeds 1.05x");
    assert!(s5_ratio <= 1.15, "{name}: settlement 5% border-strip density ratio {s5_ratio:.2}x exceeds 1.15x");
    assert!(r5_ratio <= 1.15, "{name}: rural site 5% border-strip density ratio {r5_ratio:.2}x exceeds 1.15x");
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

/// Exact distance (fraction of map short span) from `(lon, lat)` to the nearest actual clipped
/// dry map-frame cell (so ocean coastlines sharing the same axis at the far end of an isthmus or
/// peninsula are never miscounted as clipped land borders).
fn clipped_dry_border_dist_frac(w: &WorldState, dry_frame_pts: &[[f64; 2]], short_span_m: f64, lon: f64, lat: f64) -> f64 {
    if dry_frame_pts.is_empty() || short_span_m <= 0.0 {
        return f64::INFINITY;
    }
    let r = w.meta.planet_radius_meters;
    let m_lat = r * std::f64::consts::PI / 180.0;
    let m_lon = m_lat * (lat * std::f64::consts::PI / 180.0).cos().max(0.15);
    let mut best_m = f64::INFINITY;
    for &[bx, by] in dry_frame_pts {
        let dy = (lat - by) * m_lat;
        if dy.abs() >= best_m {
            continue;
        }
        let dx = (lon - bx) * m_lon;
        let d = (dx * dx + dy * dy).sqrt();
        if d < best_m {
            best_m = d;
        }
    }
    best_m / short_span_m
}

fn collect_dry_frame_pts(w: &WorldState) -> (Vec<[f64; 2]>, f64) {
    let mut pts = Vec::new();
    for c in 0..w.mesh.cell_count as usize {
        if w.mesh.cell_boundary_flags[c] == 1 && w.cells.waterbody_id[c] == -1 && w.cells.elevation_meters[c] >= 0.0 {
            pts.push([w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64]);
        }
    }
    let b = &w.meta.bounds;
    let r = w.meta.planet_radius_meters;
    let mid_lon = (b.min_lon + b.max_lon) * 0.5;
    let mid_lat = (b.min_lat + b.max_lat) * 0.5;
    let width = fmg_worldgen::core::haversine_meters(b.min_lon, mid_lat, b.max_lon, mid_lat, r);
    let height = fmg_worldgen::core::haversine_meters(mid_lon, b.min_lat, mid_lon, b.max_lat, r);
    (pts, width.min(height))
}

#[derive(Default)]
struct SubBandProfile {
    /// 1%-wide clipped-dry-edge distance bins: 0=[0..1%), 1=[1..2%), 2=[2..3%), 3=[3..4%), 4=[4..5%), 5=[5..100%]
    dry: [usize; 6],
    hab: [usize; 6],
    rural_lu: [usize; 6],
    sett: [usize; 6],
    rural: [usize; 6],
    bnd_sett: usize,
    bnd_rural: usize,
}

impl SubBandProfile {
    fn bin(d: f64) -> usize {
        if !d.is_finite() { 5 } else { ((d * 100.0).floor() as usize).min(5) }
    }

    fn accumulate(&mut self, w: &WorldState) {
        let (dry_pts, short_span_m) = collect_dry_frame_pts(w);
        let n = w.mesh.cell_count as usize;
        let lu = w.cells.rural_land_use.as_deref();
        for c in 0..n {
            if w.cells.elevation_meters[c] < 0.0 || w.cells.waterbody_id[c] != -1 {
                continue;
            }
            let d = clipped_dry_border_dist_frac(w, &dry_pts, short_span_m, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64);
            let b = Self::bin(d);
            self.dry[b] += 1;
            if score_cell_habitability(w, c) > 0.12 {
                self.hab[b] += 1;
            }
            if lu.map_or(false, |arr| arr[c] != 0) {
                self.rural_lu[b] += 1;
            }
        }
        for s in &w.settlements {
            if w.mesh.cell_boundary_flags[s.cell_id as usize] == 1 {
                self.bnd_sett += 1;
            }
            let d = clipped_dry_border_dist_frac(w, &dry_pts, short_span_m, s.lon, s.lat);
            self.sett[Self::bin(d)] += 1;
        }
        for r in w.rural_sites.as_deref().unwrap_or(&[]) {
            if w.mesh.cell_boundary_flags[r.cell_id as usize] == 1 {
                self.bnd_rural += 1;
            }
            let d = clipped_dry_border_dist_frac(w, &dry_pts, short_span_m, r.lon, r.lat);
            self.rural[Self::bin(d)] += 1;
        }
    }

    fn range_ratio(items: &[usize; 6], base: &[usize; 6], lo: usize, hi: usize) -> f64 {
        let tot_i: usize = items.iter().sum();
        let tot_b: usize = base.iter().sum();
        let b_in: usize = base[lo..hi].iter().sum();
        let i_in: usize = items[lo..hi].iter().sum();
        let b_frac = b_in as f64 / tot_b.max(1) as f64;
        if b_frac < 0.004 {
            return 0.0;
        }
        (i_in as f64 / tot_i.max(1) as f64) / b_frac
    }
}

#[test]
fn full_32k_sub_bands_have_no_displaced_inner_ring_spike() {
    let cases: [(&str, T, [u32; 4]); 5] = [
        ("mediterranean", T::Mediterranean, [11, 42, 51823, 34192]),
        ("peninsula", T::Peninsula, [11, 42, 27361, 2026]),
        ("old-world", T::OldWorld, [11, 42, 34192, 7]),
        ("isthmus", T::Isthmus, [1, 42, 78506, 2026]),
        ("fractious", T::Fractious, [7, 42, 16289, 2026]),
    ];

    for (name, tpl, seeds) in cases {
        let mut p = SubBandProfile::default();
        for seed in seeds {
            let w = gen_world(GenerateWorldParams {
                world_seed: seed,
                target_cell_count: Some(32_000),
                template: Some(tpl),
                aspect_preset: Some(MapAspectId::R16x9),
                transport_tech: Some(no_transport()),
                ..Default::default()
            });
            p.accumulate(&w);
        }
        assert_32k_sub_bands(name, &p);
    }
}

fn assert_32k_sub_bands(name: &str, p: &SubBandProfile) {
    let s_0_2 = SubBandProfile::range_ratio(&p.sett, &p.hab, 0, 2);
    let s_2_4 = SubBandProfile::range_ratio(&p.sett, &p.hab, 2, 4);
    let s_3_5 = SubBandProfile::range_ratio(&p.sett, &p.hab, 3, 5);
    let s_0_5 = SubBandProfile::range_ratio(&p.sett, &p.hab, 0, 5);
    let r_0_2 = SubBandProfile::range_ratio(&p.rural, &p.rural_lu, 0, 2);
    let r_2_4 = SubBandProfile::range_ratio(&p.rural, &p.rural_lu, 2, 4);
    let r_3_5 = SubBandProfile::range_ratio(&p.rural, &p.rural_lu, 3, 5);
    let r_0_5 = SubBandProfile::range_ratio(&p.rural, &p.rural_lu, 0, 5);
    println!(
        "[32k {name} x4] bnd=({},{}) | sett 0-2%={s_0_2:.2}x 2-4%={s_2_4:.2}x 3-5%={s_3_5:.2}x 0-5%={s_0_5:.2}x | rural/lu 0-2%={r_0_2:.2}x 2-4%={r_2_4:.2}x 3-5%={r_3_5:.2}x 0-5%={r_0_5:.2}x",
        p.bnd_sett, p.bnd_rural
    );
    assert_eq!(p.bnd_sett, 0, "32k {name}: zero boundary-ring settlements");
    assert_eq!(p.bnd_rural, 0, "32k {name}: zero boundary-ring rural sites");
    assert!(s_0_2 <= 1.15, "32k {name}: 0-2% settlement ratio {s_0_2:.2}x too high");
    assert!(s_2_4 <= 1.20, "32k {name}: 2-4% settlement ratio {s_2_4:.2}x displaced spike");
    assert!(s_3_5 <= 1.20, "32k {name}: 3-5% settlement ratio {s_3_5:.2}x displaced spike");
    assert!(s_0_5 <= 1.10, "32k {name}: 0-5% settlement ratio {s_0_5:.2}x too high");
    assert!(r_0_2 <= 1.15, "32k {name}: 0-2% rural ratio {r_0_2:.2}x too high");
    assert!(r_2_4 <= 1.35, "32k {name}: 2-4% rural ratio {r_2_4:.2}x displaced spike");
    assert!(r_3_5 <= 1.38, "32k {name}: 3-5% rural ratio {r_3_5:.2}x displaced spike");
    assert!(r_0_5 <= 1.15, "32k {name}: 0-5% rural ratio {r_0_5:.2}x too high");
}
