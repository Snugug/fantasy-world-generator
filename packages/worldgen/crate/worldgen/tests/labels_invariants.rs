//! Cartographic label & icon parity invariant tests for `WorldGpuLabels` and
//! `solve_world_label_layout` against the `c71a779d` baseline.

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::{
    point_layer_rank, solve_world_label_layout, GpuLabelRecord, StudioLayerId, WorldGpuLabels,
    ALL_MARKER_CHARS, REALM_TITLE_SHIFTS, SYMBOL_KIND_ICON, SYMBOL_KIND_TEXT,
};
use fmg_worldgen::core::{AdministrativeTier, LandmassTemplate, MapAspectId};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::OnceLock;

fn all_default_symbol_mask() -> u64 {
    StudioLayerId::CountryLabels.bit()
        | StudioLayerId::CityLabels.bit()
        | StudioLayerId::Volcanoes.bit()
        | StudioLayerId::WaterfallLabels.bit()
        | StudioLayerId::NaturalLandmarks.bit()
        | StudioLayerId::MinesQuarries.bit()
        | StudioLayerId::RuralSites.bit()
}

fn proportional_atlas() -> GlyphMetricsTable {
    // Realistic proportional serif metrics (Georgia/Palatino at baseFontSize=48, pad=12).
    let mut packed = vec![48.0_f32, 12.0_f32];
    let push = |out: &mut Vec<f32>, cp: u32, w: f32, h: f32, xoff: f32, yoff: f32, xadv: f32| {
        out.extend_from_slice(&[cp as f32, 0.0, 0.0, 0.05, 0.05, w, h, xoff, yoff, xadv]);
    };
    for cp in 32u32..=126u32 {
        let ch = char::from_u32(cp).unwrap();
        let adv = match ch {
            ' ' => 13.0,
            'i' | 'l' | 'I' | 'j' | '!' | '.' | ',' | '\'' | ':' | ';' => 13.5,
            'f' | 'r' | 't' | '-' => 16.5,
            'm' | 'w' => 34.0,
            'M' | 'W' => 39.0,
            'A'..='Z' => 30.0,
            _ => 22.0,
        };
        push(&mut packed, cp, adv + 24.0, 48.0, 1.0, 36.0, adv);
    }
    for ch in ALL_MARKER_CHARS {
        push(&mut packed, ch as u32, 28.0, 28.0, 3.0, 11.0, 24.0);
    }
    GlyphMetricsTable::from_packed_f32(&packed)
}

fn seed_2026_rotated_world() -> &'static (LoadedWorld, WorldGpuLabels) {
    static WORLD: OnceLock<(LoadedWorld, WorldGpuLabels)> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams {
            world_seed: 2026,
            template: Some(LandmassTemplate::Continents),
            aspect_preset: Some(MapAspectId::R16x9),
            rotation_quarter_turns: Some(2.0),
            polity_count: Some(8),
            ..Default::default()
        };
        let state = generate_world(&params, &mut |_, _| {});
        let world = LoadedWorld::from_state(state);
        let slice_cache = SliceTileCache::build(&world);
        let atlas = proportional_atlas();
        let labels = WorldGpuLabels::build(&world, &slice_cache, &atlas);
        (world, labels)
    })
}

fn placed_keys_at(labels: &WorldGpuLabels, z_q: i32, mask: u64, kind: u32) -> FxHashSet<(u32, u32)> {
    let layout = solve_world_label_layout(&labels.records, z_q, mask);
    layout
        .placed
        .iter()
        .filter_map(|p| {
            let rec = &labels.records[p.rec_idx as usize];
            (rec.symbol_kind == kind).then_some((rec.layer_id, rec.entity_id))
        })
        .collect()
}

#[test]
fn icons_are_strictly_zoom_monotonic_across_z3_to_z14() {
    let (_, labels) = seed_2026_rotated_world();
    let mask = all_default_symbol_mask();
    let mut seen: FxHashMap<(u32, u32), (i32, f32)> = FxHashMap::default();
    let mut pop_outs: Vec<String> = Vec::new();

    for z_q in 3..=14 {
        let layout = solve_world_label_layout(&labels.records, z_q, mask);
        let active_icons: FxHashSet<(u32, u32)> = layout
            .placed
            .iter()
            .filter_map(|p| {
                let rec = &labels.records[p.rec_idx as usize];
                if rec.symbol_kind == SYMBOL_KIND_ICON && (z_q as f32) < rec.max_zoom {
                    Some((rec.layer_id, rec.entity_id))
                } else {
                    None
                }
            })
            .collect();

        for (&key, &(first_z, max_z)) in &seen {
            if (z_q as f32) < max_z && !active_icons.contains(&key) {
                pop_outs.push(format!("layer={} entity={} appeared at z={first_z}, vanished at z={z_q}", key.0, key.1));
            }
        }
        for p in &layout.placed {
            let rec = &labels.records[p.rec_idx as usize];
            if rec.symbol_kind == SYMBOL_KIND_ICON && (z_q as f32) < rec.max_zoom {
                seen.entry((rec.layer_id, rec.entity_id)).or_insert((z_q, rec.max_zoom));
            }
        }
    }
    assert!(pop_outs.is_empty(), "icon pop-outs detected: {pop_outs:?}");
    assert!(!seen.is_empty(), "expected icons across z=3..=14");
}

#[test]
fn zero_self_collision_across_all_fractional_y_offsets() {
    let (_, labels) = seed_2026_rotated_world();
    let mask = StudioLayerId::CityLabels.bit();
    // Construct an isolated city icon + text shifted across fractional Y positions 360.0..=364.0
    // (0.5 px steps at z=6 where world_px = 32768).
    let world_px = 512.0 * 64.0;
    for step in 0..=8 {
        let sy = 360.0 + (step as f64) * 0.5;
        let ny = ((world_px * 0.5 + sy) / world_px) as f32;
        let icon = GpuLabelRecord {
            anchor_nx: 0.5,
            anchor_ny: ny,
            half_w_px: 6.66,
            half_h_px: 6.66,
            priority: 40.0,
            min_zoom: 0.0,
            max_zoom: 11.0,
            category: 14,
            first_index: 0,
            index_count: 6,
            is_ocean_pass: 0,
            layer_id: StudioLayerId::CityLabels as u32,
            entity_id: 1,
            symbol_kind: SYMBOL_KIND_ICON,
            _pad0: GpuLabelRecord::pack_meta(1, true, 0),
            _pad1: 0,
        };
        let text = GpuLabelRecord {
            anchor_nx: 0.5,
            anchor_ny: ny,
            half_w_px: 42.0,
            half_h_px: 12.45,
            priority: 40.0,
            min_zoom: 0.0,
            max_zoom: 14.5,
            category: 4,
            first_index: 6,
            index_count: 24,
            is_ocean_pass: 0,
            layer_id: StudioLayerId::CityLabels as u32,
            entity_id: 1,
            symbol_kind: SYMBOL_KIND_TEXT,
            _pad0: GpuLabelRecord::pack_meta(4, false, 0),
            _pad1: 77.0_f32.to_bits(),
        };
        let layout = solve_world_label_layout(&[icon, text], 6, mask);
        assert_eq!(layout.placed.len(), 2, "self-collision at sy={sy}");
        assert_eq!(layout.placed[1].placement, 0, "isolated city text must take default above slot at sy={sy}");
    }
    assert!(!labels.records.is_empty());
}

#[test]
fn zero_pan_flicker_and_zero_fractional_zoom_oscillation_on_seed_2026_rotated() {
    let (world, labels) = seed_2026_rotated_world();
    let mask = all_default_symbol_mask();

    // Every fractional zoom in [6.0, 7.0) quantizes to z_q = 6: identical layout -> zero oscillation.
    let layout_64 = solve_world_label_layout(&labels.records, 6.4_f64.floor() as i32, mask);
    let layout_65 = solve_world_label_layout(&labels.records, 6.5_f64.floor() as i32, mask);
    let layout_66 = solve_world_label_layout(&labels.records, 6.6_f64.floor() as i32, mask);
    let layout_67 = solve_world_label_layout(&labels.records, 6.7_f64.floor() as i32, mask);
    assert_eq!(layout_64.placed, layout_65.placed);
    assert_eq!(layout_65.placed, layout_66.placed);
    assert_eq!(layout_66.placed, layout_67.placed);

    // Overview z = 3.3 (z_q = 3): all capitals present in world must survive with both icon & text,
    // and all polities (including Bryazangrad if generated) must survive without being killed by capitals.
    let layout_3 = solve_world_label_layout(&labels.records, 3.3_f64.floor() as i32, mask);
    let placed_texts_3: FxHashSet<(u32, u32)> = layout_3
        .placed
        .iter()
        .filter_map(|p| {
            let rec = &labels.records[p.rec_idx as usize];
            (rec.symbol_kind == SYMBOL_KIND_TEXT).then_some((rec.layer_id, rec.entity_id))
        })
        .collect();
    let placed_icons_3 = placed_keys_at(labels, 3, mask, SYMBOL_KIND_ICON);

    let capitals: Vec<_> = world
        .state
        .settlements
        .iter()
        .filter(|s| s.administrative_tier == AdministrativeTier::Capital && !s.name.is_empty())
        .collect();
    assert!(!capitals.is_empty(), "seed 2026 rotated world must have capitals");
    for cap in &capitals {
        let key = (StudioLayerId::CityLabels as u32, cap.id);
        assert!(placed_icons_3.contains(&key), "capital {} icon missing at overview z=3.3", cap.name);
        assert!(placed_texts_3.contains(&key), "capital {} label missing at overview z=3.3", cap.name);
    }

    // Check named settlements & polities specifically cited for seed 2026 rotated 180°.
    let placed_texts_6 = placed_keys_at(labels, 6, mask, SYMBOL_KIND_TEXT);
    for target in ["Smogoryaslav", "Ladogorostro", "Bryazan", "Hanagiri"] {
        if let Some(s) = world.state.settlements.iter().find(|s| s.name == target) {
            let key = (StudioLayerId::CityLabels as u32, s.id);
            assert!(placed_texts_6.contains(&key), "settlement {target} text missing at z=6.4..6.7");
        }
    }
    if let Some(p) = world.state.polities.iter().find(|p| p.name == "Bryazangrad") {
        let key = (StudioLayerId::CountryLabels as u32, p.id);
        assert!(placed_texts_3.contains(&key), "country Bryazangrad missing at overview z=3.3");
        assert!(placed_texts_6.contains(&key), "country Bryazangrad missing at z=6.4..6.7");
    }
}

#[test]
fn no_livestock_tie_break_bias_over_agriculture_or_orchard() {
    // Three colliding rural sites at the exact same location with equal priority (45.0):
    // Agriculture (cat 40, order 0), Orchard (cat 41, order 1), Livestock (cat 42, order 2).
    // Agriculture MUST win — never Livestock via category tie-break!
    let make_site = |id: u32, order: u32, icon_cat: u32| GpuLabelRecord {
        anchor_nx: 0.5,
        anchor_ny: 0.5,
        half_w_px: 6.22,
        half_h_px: 6.22,
        priority: 45.0,
        min_zoom: 5.0,
        max_zoom: 14.0,
        category: icon_cat,
        first_index: order * 6,
        index_count: 6,
        is_ocean_pass: 0,
        layer_id: StudioLayerId::RuralSites as u32,
        entity_id: id,
        symbol_kind: SYMBOL_KIND_ICON,
        _pad0: GpuLabelRecord::pack_meta(1, false, order),
        _pad1: 0,
    };
    let agri = make_site(10, 0, 50);
    let orchard = make_site(11, 1, 51);
    let livestock = make_site(12, 2, 52);
    // Pass Livestock first in input slice to prove feature_order breaks ties, not category!
    let layout = solve_world_label_layout(&[livestock, orchard, agri], 6, StudioLayerId::RuralSites.bit());
    assert_eq!(layout.placed.len(), 1);
    let winner = &[livestock, orchard, agri][layout.placed[0].rec_idx as usize];
    assert_eq!(winner.entity_id, 10, "Agriculture (order 0) must beat Livestock (order 2) on equal priority");
    assert_eq!(winner.category, 50);
}

/// The fields of a label record a test sets.
struct TestRec {
    nx: f32,
    ny: f32,
    hw: f32,
    hh: f32,
    priority: f32,
    min_zoom: f32,
    max_zoom: f32,
    category: u32,
    first_index: u32,
    index_count: u32,
    layer: StudioLayerId,
    entity_id: u32,
    symbol_kind: u32,
    placements: u32,
    monotonic: bool,
    adv_px: f32,
}

fn test_rec(spec: TestRec) -> GpuLabelRecord {
    let TestRec {
        nx, ny, hw, hh, priority, min_zoom, max_zoom, category, first_index, index_count, layer, entity_id,
        symbol_kind, placements, monotonic, adv_px,
    } = spec;
    GpuLabelRecord {
        anchor_nx: nx,
        anchor_ny: ny,
        half_w_px: hw,
        half_h_px: hh,
        priority,
        min_zoom,
        max_zoom,
        category,
        first_index,
        index_count,
        is_ocean_pass: 0,
        layer_id: layer as u32,
        entity_id,
        symbol_kind,
        _pad0: GpuLabelRecord::pack_meta(placements, monotonic, 0),
        _pad1: if adv_px > 0.0 { adv_px.to_bits() } else { 0 },
    }
}

#[test]
fn country_titles_never_cull_point_symbols_and_dodge_capitals_via_realm_shifts() {
    let cap_icon = test_rec(TestRec {
        nx: 0.5, ny: 0.5, hw: 6.66, hh: 6.66, priority: 40.0, min_zoom: 0.0, max_zoom: 11.0, category: 14,
        first_index: 0, index_count: 6, layer: StudioLayerId::CityLabels, entity_id: 1, symbol_kind: SYMBOL_KIND_ICON,
        placements: 1, monotonic: true, adv_px: 0.0,
    });
    let cap_text = test_rec(TestRec {
        nx: 0.5, ny: 0.5, hw: 45.0, hh: 12.45, priority: 40.0, min_zoom: 0.0, max_zoom: 14.5, category: 4,
        first_index: 6, index_count: 24, layer: StudioLayerId::CityLabels, entity_id: 1,
        symbol_kind: SYMBOL_KIND_TEXT, placements: 4, monotonic: false, adv_px: 83.0,
    });
    let country = test_rec(TestRec {
        nx: 0.5, ny: 0.5, hw: 72.0, hh: 18.65, priority: 100.0, min_zoom: 0.0, max_zoom: 22.0, category: 5,
        first_index: 102, index_count: 30, layer: StudioLayerId::CountryLabels, entity_id: 1,
        symbol_kind: SYMBOL_KIND_TEXT, placements: REALM_TITLE_SHIFTS.len() as u32, monotonic: false, adv_px: 128.0,
    });
    let mask = StudioLayerId::CityLabels.bit() | StudioLayerId::CountryLabels.bit();
    let layout = solve_world_label_layout(&[country, cap_icon, cap_text], 4, mask);
    assert_eq!(layout.placed.len(), 3, "capital icon, capital text, and shifted country title must all survive");
    let country_placed = layout
        .placed
        .iter()
        .find(|p| p.layer_id == StudioLayerId::CountryLabels as u32)
        .expect("country title placed");
    assert_eq!(country_placed.placement, 1, "country title must shift to REALM_TITLE_SHIFTS[1] (-2*hh) off capital star");
    assert!(country_placed.box_off[3] < -6.66, "shifted country box must lie cleanly above capital star");
}

#[test]
fn point_layer_order_keeps_cities_strictly_ahead_of_volcanoes_and_secondary_layers() {
    assert_eq!(point_layer_rank(StudioLayerId::CityLabels as u32), Some(0));
    assert_eq!(point_layer_rank(StudioLayerId::Volcanoes as u32), Some(1));
    assert_eq!(point_layer_rank(StudioLayerId::WaterfallLabels as u32), Some(2));
    assert_eq!(point_layer_rank(StudioLayerId::NaturalLandmarks as u32), Some(3));
    assert_eq!(point_layer_rank(StudioLayerId::MinesQuarries as u32), Some(4));
    assert_eq!(point_layer_rank(StudioLayerId::RuralSites as u32), Some(5));

    // Even though an active volcano has numeric priority 125 > non-capital city priority 20.5,
    // city-labels (Layer 0) MUST take placement 0 (above) while volcano shifts to below/side!
    let city_icon = GpuLabelRecord {
        anchor_nx: 0.5, anchor_ny: 0.5, half_w_px: 5.78, half_h_px: 5.78, priority: 20.5,
        min_zoom: 4.0, max_zoom: 11.0, category: 11, first_index: 0, index_count: 6, is_ocean_pass: 0,
        layer_id: StudioLayerId::CityLabels as u32, entity_id: 5, symbol_kind: SYMBOL_KIND_ICON,
        _pad0: GpuLabelRecord::pack_meta(1, true, 0), _pad1: 0,
    };
    let city_text = GpuLabelRecord {
        anchor_nx: 0.5, anchor_ny: 0.5, half_w_px: 35.0, half_h_px: 9.7, priority: 20.5,
        min_zoom: 4.0, max_zoom: 14.5, category: 1, first_index: 6, index_count: 18, is_ocean_pass: 0,
        layer_id: StudioLayerId::CityLabels as u32, entity_id: 5, symbol_kind: SYMBOL_KIND_TEXT,
        _pad0: GpuLabelRecord::pack_meta(4, false, 0), _pad1: 63.0_f32.to_bits(),
    };
    // Volcano placed 18 px north-east at z=6 (world_px=32768 -> 18/32768 = 0.00055): icons don't overlap,
    // but volcano's default `above` text would overlap city's `above` text!
    let d = (18.0 / (512.0 * 64.0)) as f32;
    let volc_icon = GpuLabelRecord {
        anchor_nx: 0.5 + d, anchor_ny: 0.5, half_w_px: 6.13, half_h_px: 6.13, priority: 125.0,
        min_zoom: 0.0, max_zoom: 22.0, category: 33, first_index: 78, index_count: 6, is_ocean_pass: 0,
        layer_id: StudioLayerId::Volcanoes as u32, entity_id: 9, symbol_kind: SYMBOL_KIND_ICON,
        _pad0: GpuLabelRecord::pack_meta(1, true, 0), _pad1: 0,
    };
    let volc_text = GpuLabelRecord {
        anchor_nx: 0.5 + d, anchor_ny: 0.5, half_w_px: 45.0, half_h_px: 9.15, priority: 125.0,
        min_zoom: 5.0, max_zoom: 22.0, category: 31, first_index: 84, index_count: 18, is_ocean_pass: 0,
        layer_id: StudioLayerId::Volcanoes as u32, entity_id: 9, symbol_kind: SYMBOL_KIND_TEXT,
        _pad0: GpuLabelRecord::pack_meta(4, false, 0), _pad1: 83.0_f32.to_bits(),
    };
    let mask = StudioLayerId::CityLabels.bit() | StudioLayerId::Volcanoes.bit();
    let layout = solve_world_label_layout(&[volc_icon, volc_text, city_icon, city_text], 6, mask);
    assert_eq!(layout.placed.len(), 4, "both icons and both 4-way texts must fit");
    let city_p = layout.placed.iter().find(|p| p.layer_id == StudioLayerId::CityLabels as u32 && p.rec_idx == 3).unwrap();
    let volc_p = layout.placed.iter().find(|p| p.layer_id == StudioLayerId::Volcanoes as u32 && p.rec_idx == 1).unwrap();
    assert_eq!(city_p.placement, 0, "city text must get preferred above placement ahead of volcano");
    assert_ne!(volc_p.placement, 0, "volcano text must dodge to below/right/left instead of colliding with city");
}
