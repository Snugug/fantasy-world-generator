//! Claims about renaming a world that is already on screen (issue #44): only its names and
//! labels change, so the caches built from everything else are kept, and what is rebuilt is
//! exactly what a world built with the name from the start would have.
//!
//! One 2,000-cell world is generated once; its render caches are built twice (kept and fresh).

use fmg_worldgen::bakeoff_tiles::{GlyphMetricsTable, SliceTileCache};
use fmg_worldgen::bakeoff_world_gpu::WorldGpuCache;
use fmg_worldgen::core::{RenameEntity, WorldEdit, WorldState};
use fmg_worldgen::loaded_world::LoadedWorld;
use fmg_worldgen::pipeline::{generate_world, GenerateWorldParams};
use std::sync::OnceLock;

fn base() -> &'static WorldState {
    static WORLD: OnceLock<WorldState> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams { world_seed: 4401, target_cell_count: Some(2_000), ..Default::default() };
        generate_world(&params, &mut |_, _| {})
    })
}

fn rename_first(name: &str) -> WorldEdit {
    let p = &base().polities[0];
    WorldEdit::Rename { entity: RenameEntity::Polity, id: p.id, was: p.name.clone(), name: name.to_owned() }
}

/// The base world renamed from the start, and its caches built afresh.
fn built_renamed(name: &str) -> (LoadedWorld, SliceTileCache, WorldGpuCache) {
    let mut world = LoadedWorld::from_state(base().clone());
    world.set_finish_edits(&[rename_first(name)]);
    let slice = SliceTileCache::build(&world);
    let gpu = WorldGpuCache::build(&world, &slice, &GlyphMetricsTable::ascii_default());
    (world, slice, gpu)
}

#[test]
fn a_world_renamed_on_screen_has_the_labels_of_one_built_with_the_name() {
    let atlas = GlyphMetricsTable::ascii_default();
    let mut world = LoadedWorld::from_state(base().clone());
    let mut slice = SliceTileCache::build(&world);
    let mut gpu = WorldGpuCache::build(&world, &slice, &atlas);
    let (scene_before, terrain_before) = (format!("{:?}", gpu.scene), format!("{:?}", gpu.terrain));
    let labels_before = format!("{:?}", gpu.labels);

    world.set_finish_edits(&[rename_first("Aldmoor Reach")]);
    slice.relabel_countries(&world);
    gpu.relabel(&world, &slice, &atlas);

    let (_, fresh_slice, fresh_gpu) = built_renamed("Aldmoor Reach");
    assert_eq!(format!("{:?}", slice.country_labels), format!("{:?}", fresh_slice.country_labels));
    assert!(slice.country_labels.iter().any(|l| l.name == "Aldmoor Reach"));
    assert_eq!(slice.world_extra_chars(), fresh_slice.world_extra_chars());
    assert_eq!(format!("{:?}", gpu.labels), format!("{:?}", fresh_gpu.labels));
    assert_ne!(format!("{:?}", gpu.labels), labels_before);
    assert_eq!(format!("{:?}", gpu.scene), scene_before);
    assert_eq!(format!("{:?}", gpu.terrain), terrain_before);
}

#[test]
fn renaming_keeps_the_tile_caches_and_the_tiles() {
    let mut world = LoadedWorld::from_state(base().clone());
    let tile_before = world.compile_tile_bundle(3, 4, 3);
    let terrain_before = world.terrain_tile_cache().map(std::ptr::from_ref);
    assert!(terrain_before.is_some());
    world.set_finish_edits(&[rename_first("Aldmoor Reach")]);
    assert_eq!(world.terrain_tile_cache().map(std::ptr::from_ref), terrain_before);
    assert_eq!(world.compile_tile_bundle(3, 4, 3), tile_before);
}

#[test]
fn only_a_name_with_new_characters_changes_the_glyph_charset() {
    let plain = LoadedWorld::from_state(base().clone()).glyph_atlas_charset();
    assert_eq!(built_renamed("Aldmoor Reach").0.glyph_atlas_charset(), plain);
    assert_ne!(built_renamed("Ærø 東国").0.glyph_atlas_charset(), plain);
}

#[test]
fn hit_tests_name_the_country_by_its_new_name() {
    let mut world = LoadedWorld::from_state(base().clone());
    let capital = base().settlements.iter().find(|s| s.polity_id == base().polities[0].id).expect("a settlement of the country");
    let before = world.hit_test_jsb(capital.lon, capital.lat, 4.0).expect("hit");
    world.set_finish_edits(&[rename_first("Aldmoor Reach")]);
    let after = world.hit_test_jsb(capital.lon, capital.lat, 4.0).expect("hit");
    let fresh = built_renamed("Aldmoor Reach").0.hit_test_jsb(capital.lon, capital.lat, 4.0).expect("hit");
    assert_eq!(after, fresh);
    assert_ne!(after, before);
}
