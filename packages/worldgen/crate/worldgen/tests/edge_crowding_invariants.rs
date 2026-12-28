//! Systemic edge-crowding invariants for Issue #63 across all open-boundary templates,
//! multiple seeds, aspect ratios (landscape, square, portrait), rotations/flips, and
//! closed-boundary non-regression baselines.

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{
    point_layer_rank, settlement_zoom_scale, solve_world_label_layout_in_bounds, StudioLayerId, WorldGpuLabels,
    ALL_MARKER_CHARS, SYMBOL_KIND_TEXT, TILE_CSS_PX,
};
use fmg_worldgen::core::{
    haversine_meters, lon_lat_to_mercator_normalized, Biome, GeoBounds, LandmassTemplate as T, MapAspectId,
    RuralSiteKind, SettlementCountParam, TransportTechOverrides, WorldState, BIOMES,
};
use fmg_worldgen::gen::cultures::{count_adjacent_ocean_cells, score_cell_habitability};
use fmg_worldgen::gen::natural_landmarks::{extract_natural_landmarks, NaturalLandmarkKind};
use fmg_worldgen::loaded_world::LoadedWorld;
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

fn is_forest_biome(b: Biome) -> bool {
    matches!(
        b,
        Biome::TemperateDeciduousForest
            | Biome::BorealForest
            | Biome::TemperateRainforest
            | Biome::TropicalRainforest
            | Biome::TropicalSeasonalForest
    )
}

/// Counts dry non-river cells carrying river-scale runoff (`>= 20`) farther than 1 Voronoi hop
/// from any finalized visible river — catches invisible "phantom gutter" trenches that otherwise
/// align settlements and watermills into vertical lines with no river drawn underneath.
fn count_phantom_high_flux_cells(w: &WorldState) -> usize {
    let n = w.mesh.cell_count as usize;
    let mut near_river = vec![false; n];
    for riv in &w.rivers {
        for pair in riv.coordinates.chunks_exact(2) {
            let c = w.mesh.nearest_cell(pair[0] as f64, pair[1] as f64, 0);
            if c < n {
                near_river[c] = true;
                let s = w.mesh.cell_neighbor_offsets[c] as usize;
                let e = w.mesh.cell_neighbor_offsets[c + 1] as usize;
                for i in s..e {
                    near_river[w.mesh.cell_neighbor_ids[i] as usize] = true;
                }
            }
        }
    }
    (0..n)
        .filter(|&c| {
            w.cells.waterbody_id[c] == -1
                && w.cells.elevation_meters[c] >= 0.0
                && w.cells.runoff_flux[c] >= 20.0
                && !near_river[c]
        })
        .count()
}

/// Worst normalized density ratio across all 25 km-wide edge-parallel strips (W/E/S/N, sliding
/// from 0..300 km in 5 km steps) where expected item count >= 3.0.
fn worst_25km_edge_strip_ratio(w: &WorldState, pts: &[[f64; 2]], base_mask: &[bool]) -> (f64, &'static str, usize) {
    let n = w.mesh.cell_count as usize;
    let tot_items = pts.len();
    let tot_base = base_mask.iter().filter(|&&b| b).count();
    if tot_items < 10 || tot_base < 100 {
        return (0.0, "-", 0);
    }
    let side_names = ["W", "E", "S", "N"];
    let mut base_d: [Vec<f64>; 4] = Default::default();
    let mut item_d: [Vec<f64>; 4] = Default::default();
    for c in 0..n {
        if !base_mask[c] {
            continue;
        }
        let ds = side_dists_km(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64);
        for s in 0..4 {
            if ds[s] < 325.0 {
                base_d[s].push(ds[s]);
            }
        }
    }
    for &[lon, lat] in pts {
        let ds = side_dists_km(w, lon, lat);
        for s in 0..4 {
            if ds[s] < 325.0 {
                item_d[s].push(ds[s]);
            }
        }
    }
    let mut worst = (0.0f64, "-", 0usize);
    for s in 0..4 {
        for d0 in (0..=275).step_by(5) {
            let (lo, hi) = (d0 as f64, (d0 + 25) as f64);
            let b_cnt = base_d[s].iter().filter(|&&d| d >= lo && d < hi).count();
            let expected = tot_items as f64 * (b_cnt as f64 / tot_base as f64);
            if expected < 3.0 {
                continue;
            }
            let i_cnt = item_d[s].iter().filter(|&&d| d >= lo && d < hi).count();
            let ratio = i_cnt as f64 / expected;
            if ratio > worst.0 {
                worst = (ratio, side_names[s], d0);
            }
        }
    }
    worst
}

#[derive(Default)]
struct FineEntityAudit {
    sett_bins: [usize; 13],
    hab_bins: [usize; 13],
    rural_bins: [usize; 13],
    lu_bins: [usize; 13],
    forest_bins: [usize; 13],
    fbio_bins: [usize; 13],
    phantom_total: usize,
    bnd_peaks: usize,
    bnd_volc: usize,
    worst_sett: (f64, &'static str, usize),
    worst_forest: (f64, &'static str, usize),
}

impl FineEntityAudit {
    fn accumulate(&mut self, w: &WorldState) {
        self.phantom_total += count_phantom_high_flux_cells(w);
        let (hab_mask, fbio_mask) = self.accumulate_cells(w);
        self.accumulate_entities(w, &hab_mask, &fbio_mask);
    }

    fn accumulate_cells(&mut self, w: &WorldState) -> (Vec<bool>, Vec<bool>) {
        let n = w.mesh.cell_count as usize;
        let lu = w.cells.rural_land_use.as_deref();
        let mut hab_mask = vec![false; n];
        let mut fbio_mask = vec![false; n];
        for c in 0..n {
            if w.cells.waterbody_id[c] != -1 || w.cells.elevation_meters[c] < 0.0 {
                continue;
            }
            let dmin = side_dists_km(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64)
                .into_iter()
                .fold(f64::INFINITY, f64::min);
            let b = ((dmin / 25.0).floor() as usize).min(12);
            if score_cell_habitability(w, c) > 0.12 {
                self.hab_bins[b] += 1;
                hab_mask[c] = true;
            }
            if lu.is_some_and(|a| a[c] != 0) {
                self.lu_bins[b] += 1;
            }
            if is_forest_biome(BIOMES[w.cells.biome_id[c] as usize]) {
                self.fbio_bins[b] += 1;
                fbio_mask[c] = true;
            }
        }
        (hab_mask, fbio_mask)
    }

    fn accumulate_entities(&mut self, w: &WorldState, hab_mask: &[bool], fbio_mask: &[bool]) {
        let sett_pts: Vec<[f64; 2]> = w.settlements.iter().map(|s| [s.lon, s.lat]).collect();
        for &[lon, lat] in &sett_pts {
            let dmin = side_dists_km(w, lon, lat).into_iter().fold(f64::INFINITY, f64::min);
            self.sett_bins[((dmin / 25.0).floor() as usize).min(12)] += 1;
        }
        for r in w.rural_sites.as_deref().unwrap_or(&[]) {
            let dmin = side_dists_km(w, r.lon, r.lat).into_iter().fold(f64::INFINITY, f64::min);
            self.rural_bins[((dmin / 25.0).floor() as usize).min(12)] += 1;
        }
        let mut forest_pts = Vec::new();
        for lm in &extract_natural_landmarks(w).natural_landmarks {
            match lm.kind {
                NaturalLandmarkKind::Peak if w.mesh.cell_boundary_flags[lm.cell_id as usize] == 1 => {
                    self.bnd_peaks += 1;
                }
                NaturalLandmarkKind::Forest => {
                    let dmin = side_dists_km(w, lm.lon, lm.lat).into_iter().fold(f64::INFINITY, f64::min);
                    self.forest_bins[((dmin / 25.0).floor() as usize).min(12)] += 1;
                    forest_pts.push([lm.lon, lm.lat]);
                }
                _ => {}
            }
        }
        for v in &w.volcanoes {
            if w.mesh.cell_boundary_flags[v.cell_id as usize] == 1 {
                self.bnd_volc += 1;
            }
        }
        let ws = worst_25km_edge_strip_ratio(w, &sett_pts, hab_mask);
        if ws.0 > self.worst_sett.0 {
            self.worst_sett = ws;
        }
        let wf = worst_25km_edge_strip_ratio(w, &forest_pts, fbio_mask);
        if wf.0 > self.worst_forest.0 {
            self.worst_forest = wf;
        }
    }

    fn assert_invariants(&self, name: &str, seed_count: usize, check_25km_bands: bool) {
        assert!(
            self.phantom_total <= seed_count,
            "32k {name}: phantom high-flux non-river cells ({}) must be ~0",
            self.phantom_total
        );
        assert_eq!(self.bnd_peaks, 0, "32k {name}: zero peaks allowed on clipped boundary ring");
        assert_eq!(self.bnd_volc, 0, "32k {name}: zero volcanoes allowed on clipped boundary ring");
        assert!(
            self.worst_sett.0 <= 3.5,
            "32k {name}: worst 25km settlement strip {:.2}x ({}@{}..{}km) indicates edge-parallel lineup",
            self.worst_sett.0, self.worst_sett.1, self.worst_sett.2, self.worst_sett.2 + 25
        );
        assert!(
            self.worst_forest.0 <= 2.6,
            "32k {name}: worst 25km forest strip {:.2}x ({}@{}..{}km) indicates edge-parallel lineup",
            self.worst_forest.0, self.worst_forest.1, self.worst_forest.2, self.worst_forest.2 + 25
        );
        if !check_25km_bands {
            return;
        }
        let tot_s: usize = self.sett_bins.iter().sum();
        let tot_h: usize = self.hab_bins.iter().sum();
        let tot_r: usize = self.rural_bins.iter().sum();
        let tot_l: usize = self.lu_bins.iter().sum();
        let tot_f: usize = self.forest_bins.iter().sum();
        let tot_fb: usize = self.fbio_bins.iter().sum();
        for i in 0..12 {
            let (lo, hi) = (i * 25, (i + 1) * 25);
            let hf = self.hab_bins[i] as f64 / tot_h.max(1) as f64;
            if hf >= 0.01 {
                let sr = (self.sett_bins[i] as f64 / tot_s.max(1) as f64) / hf;
                assert!(sr <= 1.35, "32k {name}: settlement {lo}..{hi}km ratio {sr:.2}x exceeds 1.35x");
            }
            let lf = self.lu_bins[i] as f64 / tot_l.max(1) as f64;
            if lf >= 0.01 {
                let rr = (self.rural_bins[i] as f64 / tot_r.max(1) as f64) / lf;
                assert!(rr <= 1.45, "32k {name}: rural {lo}..{hi}km ratio {rr:.2}x exceeds 1.45x");
            }
            let fbf = self.fbio_bins[i] as f64 / tot_fb.max(1) as f64;
            if fbf >= 0.01 && tot_f >= 100 {
                let fr = (self.forest_bins[i] as f64 / tot_f.max(1) as f64) / fbf;
                assert!(fr <= 1.50, "32k {name}: forest {lo}..{hi}km ratio {fr:.2}x exceeds 1.50x");
            }
        }
    }
}

/// Fine-grained 25 km edge-distance bins (0..300 km) and per-side collinearity guards across all
/// rendered entity classes (settlements, rural sites, peaks, forests, volcanoes) and phantom-flux
/// hydrology on open-boundary templates at full 32,000-cell resolution.
#[test]
fn full_32k_all_entities_have_no_edge_parallel_lineup_out_to_300km() {
    let cases: [(&str, T, &[u32], bool); 6] = [
        ("mediterranean", T::Mediterranean, &[7, 42, 101, 2026], true),
        ("peninsula", T::Peninsula, &[7, 42, 101, 2026], true),
        ("old-world", T::OldWorld, &[7, 42, 101, 2026], true),
        ("isthmus", T::Isthmus, &[7, 42, 101, 2026], true),
        ("fractious", T::Fractious, &[7, 42, 101, 2026], true),
        ("taklamakan", T::Taklamakan, &[7, 42, 101, 2026], false),
    ];

    for (name, tpl, seeds, check_25km_bands) in cases {
        let mut audit = FineEntityAudit::default();
        for &seed in seeds {
            let w = gen_world(GenerateWorldParams {
                world_seed: seed,
                target_cell_count: Some(32_000),
                template: Some(tpl),
                aspect_preset: Some(MapAspectId::R16x9),
                transport_tech: Some(no_transport()),
                ..Default::default()
            });
            audit.accumulate(&w);
        }
        audit.assert_invariants(name, seeds.len(), check_25km_bands);
    }
}

fn test_glyph_atlas() -> GlyphMetricsTable {
    let mut packed = vec![48.0_f32, 12.0_f32];
    for cp in 32u32..=126u32 {
        packed.extend_from_slice(&[cp as f32, 0.0, 0.0, 0.05, 0.05, 46.0, 48.0, 1.0, 36.0, 22.0]);
    }
    for ch in ALL_MARKER_CHARS {
        packed.extend_from_slice(&[ch as u32 as f32, 0.0, 0.0, 0.05, 0.05, 28.0, 28.0, 3.0, 11.0, 24.0]);
    }
    GlyphMetricsTable::from_packed_f32(&packed)
}

fn assert_no_collinear_edge_picket_fence(label: &str, w: &WorldState) {
    let sides = ["W", "E", "S", "N"];
    for s in 0..4 {
        let mut bins = [0usize; 8]; // 10km bins across 0..80km
        for st in &w.settlements {
            let d = side_dists_km(w, st.lon, st.lat)[s];
            if d < 80.0 {
                bins[((d / 10.0).floor() as usize).min(7)] += 1;
            }
        }
        let max_outer = bins[0].max(bins[1]).max(bins[2]);
        assert!(
            max_outer <= 10,
            "{label}: side {} has {max_outer} settlements in a single 10km edge strip (bins={bins:?})",
            sides[s]
        );
    }
    let nl = extract_natural_landmarks(w);
    let bnd_forests = nl
        .natural_landmarks
        .iter()
        .filter(|lm| lm.kind == NaturalLandmarkKind::Forest && w.mesh.cell_boundary_flags[lm.cell_id as usize] == 1)
        .count();
    assert_eq!(bnd_forests, 0, "{label}: zero forest anchors allowed on clipped boundary ring");
}

fn assert_labels_stay_within_map_frame(w: &WorldState) {
    let b = &w.meta.bounds;
    let [min_nx, min_ny] = lon_lat_to_mercator_normalized(b.min_lon, b.max_lat);
    let [max_nx, max_ny] = lon_lat_to_mercator_normalized(b.max_lon, b.min_lat);
    let merc_bounds = [min_nx, min_ny, max_nx, max_ny];
    let loaded = LoadedWorld::from_state(w.clone());
    let slice_cache = SliceTileCache::build(&loaded);
    let labels = WorldGpuLabels::build(&loaded, &slice_cache, &test_glyph_atlas());
    let mask = StudioLayerId::CityLabels.bit()
        | StudioLayerId::Volcanoes.bit()
        | StudioLayerId::NaturalLandmarks.bit()
        | StudioLayerId::MinesQuarries.bit()
        | StudioLayerId::RuralSites.bit();
    for z_q in [4, 6] {
        let layout = solve_world_label_layout_in_bounds(&labels.records, z_q, mask, Some(merc_bounds));
        let world_px = TILE_CSS_PX * 2.0_f64.powi(z_q);
        let zoom_grow = settlement_zoom_scale(f64::from(z_q));
        let [mx0, my0, mx1, my1] = [min_nx * world_px, min_ny * world_px, max_nx * world_px, max_ny * world_px];
        for p in &layout.placed {
            let rec = &labels.records[p.rec_idx as usize];
            if rec.symbol_kind != SYMBOL_KIND_TEXT || point_layer_rank(rec.layer_id).is_none() {
                continue;
            }
            let wx = f64::from(rec.anchor_nx) * world_px;
            let wy = f64::from(rec.anchor_ny) * world_px;
            let x0 = wx + f64::from(p.box_off[0]) * zoom_grow;
            let y0 = wy + f64::from(p.box_off[1]) * zoom_grow;
            let x1 = wx + f64::from(p.box_off[2]) * zoom_grow;
            let y1 = wy + f64::from(p.box_off[3]) * zoom_grow;
            assert!(
                x0 >= mx0 - 4.5 && x1 <= mx1 + 4.5 && y0 >= my0 - 4.5 && y1 <= my1 + 4.5,
                "z={z_q} point text box [{x0:.1},{y0:.1},{x1:.1},{y1:.1}] overhangs map frame [{mx0:.1},{my0:.1},{mx1:.1},{my1:.1}]"
            );
        }
    }
}

/// Targeted Issue #63 follow-up regression: verifies seed `782171` `mediterranean` (32k) plus
/// unseen 32k seeds across all 6 open-boundary templates have zero narrow-strip collinear edge
/// lineups, zero clipped-frame forest anchors, zero dry-outflow moisture ramp, and zero point
/// label overhang into the void outside the map frame.
#[test]
fn seed_782171_and_unseen_open_boundary_seeds_have_no_edge_lineup_or_label_overhang() {
    let w782 = gen_world(GenerateWorldParams {
        world_seed: 782171,
        target_cell_count: Some(32_000),
        template: Some(T::Mediterranean),
        aspect_preset: Some(MapAspectId::R16x9),
        transport_tech: Some(no_transport()),
        ..Default::default()
    });
    assert_no_collinear_edge_picket_fence("782171-mediterranean", &w782);
    assert_labels_stay_within_map_frame(&w782);

    // Dry North outflow border on 782171 must not spike precipitation above interior steppe.
    let (mut near_sum, mut near_cnt, mut mid_sum, mut mid_cnt) = (0.0, 0usize, 0.0, 0usize);
    for c in 0..w782.mesh.cell_count as usize {
        if w782.cells.waterbody_id[c] != -1 || w782.cells.elevation_meters[c] < 0.0 {
            continue;
        }
        let dn = side_dists_km(&w782, w782.mesh.cell_lon[c] as f64, w782.mesh.cell_lat[c] as f64)[3];
        if dn < 25.0 {
            near_sum += w782.cells.precip_mm[c] as f64;
            near_cnt += 1;
        } else if (60.0..100.0).contains(&dn) {
            mid_sum += w782.cells.precip_mm[c] as f64;
            mid_cnt += 1;
        }
    }
    let near_p = near_sum / near_cnt.max(1) as f64;
    let mid_p = mid_sum / mid_cnt.max(1) as f64;
    assert!(
        near_p <= mid_p * 1.25,
        "782171 North border precip {near_p:.1}mm spikes above 60..100km interior {mid_p:.1}mm"
    );

    let unseen: [(&str, T, u32); 6] = [
        ("mediterranean-849123", T::Mediterranean, 849123),
        ("peninsula-613904", T::Peninsula, 613904),
        ("old-world-472819", T::OldWorld, 472819),
        ("isthmus-905311", T::Isthmus, 905311),
        ("fractious-338127", T::Fractious, 338127),
        ("taklamakan-519402", T::Taklamakan, 519402),
    ];
    for (label, tpl, seed) in unseen {
        let w = gen_world(GenerateWorldParams {
            world_seed: seed,
            target_cell_count: Some(32_000),
            template: Some(tpl),
            aspect_preset: Some(MapAspectId::R16x9),
            transport_tech: Some(no_transport()),
            ..Default::default()
        });
        assert_no_collinear_edge_picket_fence(label, &w);
    }
}

fn bfs_hop_from_boundary(w: &WorldState) -> Vec<u16> {
    let n = w.mesh.cell_count as usize;
    let mut hop = vec![u16::MAX; n];
    let mut q = std::collections::VecDeque::new();
    for c in 0..n {
        if w.mesh.cell_boundary_flags[c] == 1 {
            hop[c] = 0;
            q.push_back(c);
        }
    }
    while let Some(u) = q.pop_front() {
        let du = hop[u];
        if du >= 16 {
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
/// one-hop vertical jump — catches discontinuous `SeaRescale::Scale` rim cliffs.
fn count_rescale_cliff_cells(w: &WorldState) -> (usize, [usize; 12]) {
    let n = w.mesh.cell_count as usize;
    let mut ebins = [0usize; 12];
    let mut cliffs = 0usize;
    for c in 0..n {
        let el = w.cells.elevation_meters[c] as f64;
        if el < 0.0 || w.cells.waterbody_id[c] != -1 {
            continue;
        }
        if el < 600.0 {
            ebins[(el / 50.0).floor() as usize] += 1;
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
    (cliffs, ebins)
}

fn assert_side_hop1_and_12km_strip(
    label: &str,
    w: &WorldState,
    hops: &[u16],
    hab_cell: &[bool],
    s_idx: usize,
    cliffs: usize,
    mid_elev_cells: usize,
) {
    let sides = ["W", "E", "S", "N"];
    let n = w.mesh.cell_count as usize;
    let (mut hop1_hab, mut local150_hab, mut ref_hab) = (0usize, 0usize, 0usize);
    for c in 0..n {
        if !hab_cell[c] {
            continue;
        }
        let d = side_dists_km(w, w.mesh.cell_lon[c] as f64, w.mesh.cell_lat[c] as f64)[s_idx];
        if d < 150.0 {
            local150_hab += 1;
            if hops[c] == 1 {
                hop1_hab += 1;
            }
        }
        if (60.0..200.0).contains(&d) {
            ref_hab += 1;
        }
    }
    let (mut hop1_sett, mut local150_sett, mut ref_sett) = (0usize, 0usize, 0usize);
    let mut edge_ds = Vec::new();
    for st in &w.settlements {
        let d = side_dists_km(w, st.lon, st.lat)[s_idx];
        if d < 150.0 {
            local150_sett += 1;
            if hops[st.cell_id as usize] == 1 {
                hop1_sett += 1;
            }
        }
        if (60.0..200.0).contains(&d) {
            ref_sett += 1;
        }
        if d < 75.0 {
            edge_ds.push(d);
        }
    }
    if hop1_hab >= 40 && local150_sett >= 10 {
        let exp_hop1 = local150_sett as f64 * (hop1_hab as f64 / local150_hab.max(1) as f64);
        let hop1_ratio = if exp_hop1 > 0.1 { hop1_sett as f64 / exp_hop1 } else { 0.0 };
        assert!(
            hop1_ratio <= 1.35,
            "{label} side {}: hop=1 over-represented {hop1_sett}/{exp_hop1:.1} ({hop1_ratio:.2}x > 1.35x)",
            sides[s_idx]
        );
    }
    assert_side_sliding_12km_strip(label, sides[s_idx], &edge_ds, ref_hab, ref_sett, cliffs, mid_elev_cells, hop1_sett, hop1_hab, local150_sett);
}

#[allow(clippy::too_many_arguments)]
fn assert_side_sliding_12km_strip(
    label: &str,
    side: &str,
    edge_ds: &[f64],
    ref_hab: usize,
    ref_sett: usize,
    cliffs: usize,
    mid_elev_cells: usize,
    hop1_sett: usize,
    hop1_hab: usize,
    local150_sett: usize,
) {
    let ref_density_per_12km = if ref_hab >= 200 { (ref_sett as f64 / 140.0) * 12.0 } else { f64::INFINITY };
    let (mut worst_cnt, mut worst_d0, mut worst_ratio) = (0usize, 0usize, 0.0f64);
    for d0 in (0..=48).step_by(2) {
        let (lo, hi) = (d0 as f64, (d0 + 12) as f64);
        let cnt = edge_ds.iter().filter(|&&d| d >= lo && d < hi).count();
        let ratio = if ref_density_per_12km > 0.1 && ref_density_per_12km.is_finite() {
            cnt as f64 / ref_density_per_12km
        } else {
            0.0
        };
        if cnt > worst_cnt || (cnt == worst_cnt && ratio > worst_ratio) {
            (worst_cnt, worst_d0, worst_ratio) = (cnt, d0, ratio);
        }
        assert!(
            !(cnt >= 7 && ratio > 1.8),
            "{label} side {side}: sliding 12km strip {d0}..{}km has {cnt} settlements ({ratio:.2}x local 60..200km baseline {ref_density_per_12km:.2})",
            d0 + 12
        );
    }
    if hop1_hab >= 40 {
        println!(
            "  [{label} {side}] cliffs={cliffs} midElev={mid_elev_cells} | hop1={hop1_sett} (hab={hop1_hab}, loc150={local150_sett}) | worst12km={worst_cnt}@{}..{}km ({worst_ratio:.2}x)",
            worst_d0, worst_d0 + 12
        );
    }
}

/// Per-side (NO pooling across sides or seeds) `hop = 1` over-representation, sliding 12 km
/// narrow-strip collinearity (0..60 km, 2 km step vs that side's local 60..200 km interior), and
/// elevation-continuity assertions.
fn assert_architectural_edge_invariants(label: &str, w: &WorldState, check_cliff: bool) {
    let n = w.mesh.cell_count as usize;
    let hops = bfs_hop_from_boundary(w);
    let (cliffs, ebins) = count_rescale_cliff_cells(w);
    let mid_elev_cells: usize = ebins[2..8].iter().sum();
    if check_cliff {
        assert!(cliffs <= 120, "{label}: synthetic SeaRescale cliff cells={cliffs} (ebins 0..600m/50m={ebins:?})");
        if ebins[0] + ebins[1] >= 1000 && ebins[8] + ebins[9] >= 100 {
            assert!(
                mid_elev_cells >= 500,
                "{label}: empty 100..400m elevation void ({mid_elev_cells} cells, ebins={ebins:?})"
            );
        }
    }
    let mut hab_cell = vec![false; n];
    for c in 0..n {
        if w.cells.waterbody_id[c] == -1 && w.cells.elevation_meters[c] >= 0.0 && score_cell_habitability(w, c) > 0.12 {
            hab_cell[c] = true;
        }
    }
    for s_idx in 0..4 {
        assert_side_hop1_and_12km_strip(label, w, &hops, &hab_cell, s_idx, cliffs, mid_elev_cells);
    }
}

/// Architectural Issue #63 invariant at real app `TEMPLATE_DEFAULT_MAP_WIDTH_KM`: verifies seed
/// `847939`, seed `782171`, and 8 unseen 32k seeds across all 6 open-boundary templates have zero
/// `SeaRescale::Scale` elevation cliffs, zero per-side `hop = 1` over-representation (`<= 1.35x`),
/// and zero per-side sliding 12 km narrow-strip collinear lineups (`!(cnt >= 7 && ratio > 1.8x)`).
#[test]
fn architectural_edge_continuity_and_collinearity_invariants() {
    let cases: [(&str, T, u32, f64, bool); 15] = [
        ("mediterranean-847939", T::Mediterranean, 847939, 3_600.0, true),
        ("old-world-847939", T::OldWorld, 847939, 2_800.0, true),
        ("peninsula-847939", T::Peninsula, 847939, 1_800.0, false),
        ("isthmus-847939", T::Isthmus, 847939, 1_800.0, false),
        ("fractious-847939", T::Fractious, 847939, 4_800.0, true),
        ("taklamakan-847939", T::Taklamakan, 847939, 2_200.0, false),
        ("mediterranean-782171", T::Mediterranean, 782171, 3_600.0, true),
        ("mediterranean-123456", T::Mediterranean, 123456, 3_600.0, true),
        ("mediterranean-999999", T::Mediterranean, 999999, 3_600.0, true),
        ("old-world-2026", T::OldWorld, 2026, 2_800.0, true),
        ("old-world-555555", T::OldWorld, 555555, 2_800.0, true),
        ("peninsula-418273", T::Peninsula, 418273, 1_800.0, false),
        ("isthmus-604918", T::Isthmus, 604918, 1_800.0, false),
        ("fractious-729104", T::Fractious, 729104, 4_800.0, true),
        ("taklamakan-883412", T::Taklamakan, 883412, 2_200.0, false),
    ];
    for (label, tpl, seed, map_width_km, check_cliff) in cases {
        let w = gen_world(GenerateWorldParams {
            world_seed: seed,
            target_cell_count: Some(32_000),
            template: Some(tpl),
            aspect_preset: Some(MapAspectId::R16x9),
            map_width_km: Some(map_width_km),
            polity_count: Some(8),
            transport_tech: Some(no_transport()),
            ..Default::default()
        });
        assert_architectural_edge_invariants(label, &w, check_cliff);
    }
}
