//! Claims about biome paint (issue #44, design docs/superpowers/specs/2026-12-26-editing-base-design.md):
//! a paint record is applied before the biome step, pins the cells it paints, is guarded by the
//! fingerprint of the land it was made for, and survives the Width and Climate re-runs.
//!
//! 2,000-cell worlds: one unpainted and one painted are generated once and shared; the guard
//! tests generate five more and the mixed-list test two; the re-run tests re-run settlements and climate once each.

use fmg_worldgen::core::{Biome, RenameEntity, WorldEdit, WorldState, BIOMES, PIN_BIOME};
use fmg_worldgen::gen::edits::land_fingerprint;
use fmg_worldgen::gen::world::recompute_world_climate::{recompute_world_climate, rescale_world_state};
use fmg_worldgen::jsb;
use fmg_worldgen::pipeline::{generate_world, generate_world_with_edits, GenerateWorldParams};
use std::sync::OnceLock;

fn params() -> GenerateWorldParams {
    GenerateWorldParams { world_seed: 4402, target_cell_count: Some(2_000), ..Default::default() }
}

fn base() -> &'static WorldState {
    static WORLD: OnceLock<WorldState> = OnceLock::new();
    WORLD.get_or_init(|| generate_world(&params(), &mut |_, _| {}))
}

fn biome(b: Biome) -> u8 {
    BIOMES.iter().position(|&x| x == b).expect("a biome of the table") as u8
}

fn is_dry(state: &WorldState, c: usize) -> bool {
    state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1
}

/// Every seventh dry cell of the unpainted world, and one water cell, in ascending order.
fn painted_cells() -> Vec<u32> {
    let world = base();
    let n = world.mesh.cell_count as usize;
    let mut cells: Vec<u32> = (0..n).filter(|&c| is_dry(world, c)).step_by(7).map(|c| c as u32).collect();
    cells.push((0..n).find(|&c| !is_dry(world, c)).expect("a water cell") as u32);
    cells.sort_unstable();
    cells
}

/// Desert on every painted cell, or tundra where the generator already put desert.
fn painted_biomes() -> Vec<u8> {
    let world = base();
    let desert = biome(Biome::Desert);
    painted_cells().iter().map(|&c| if world.cells.biome_id[c as usize] == desert { biome(Biome::Tundra) } else { desert }).collect()
}

fn paint() -> WorldEdit {
    WorldEdit::PaintBiome { land: land_fingerprint(base()), cells: painted_cells(), biomes: painted_biomes() }
}

fn generate(edits: &[WorldEdit]) -> (WorldState, Vec<u32>) {
    let (state, report) = generate_world_with_edits(&params(), edits, &mut |_, _| {});
    (state, report.orphaned)
}

fn painted() -> &'static WorldState {
    static WORLD: OnceLock<WorldState> = OnceLock::new();
    WORLD.get_or_init(|| {
        let (state, orphaned) = generate(&[paint()]);
        assert!(orphaned.is_empty(), "the paint record fits the land it was made for");
        state
    })
}

fn bytes(state: &WorldState) -> Vec<u8> {
    jsb::to_bytes(state).expect("encode world")
}

/// Asserts every painted dry cell of `state` holds its painted biome and the biome pin.
fn assert_paint_held(state: &WorldState) {
    for (&c, &b) in painted_cells().iter().zip(&painted_biomes()) {
        let c = c as usize;
        if is_dry(base(), c) {
            assert_eq!(state.cells.biome_id[c], b, "cell {c} keeps its painted biome");
            assert_ne!(state.cells.pinned_mask[c] & PIN_BIOME, 0, "cell {c} is pinned");
        }
    }
}

#[test]
fn painted_dry_cells_hold_their_biome_and_are_pinned() {
    assert_paint_held(painted());
    assert_eq!(painted().meta.painted_land.as_deref(), Some(land_fingerprint(base()).as_str()));
}

#[test]
fn a_painted_water_cell_stays_water_and_unpinned() {
    let water = painted_cells().into_iter().find(|&c| !is_dry(base(), c as usize)).expect("a water cell") as usize;
    assert_eq!(painted().cells.biome_id[water], base().cells.biome_id[water]);
    assert_eq!(painted().cells.pinned_mask[water] & PIN_BIOME, 0);
}

#[test]
fn only_painted_cells_are_pinned() {
    let cells = painted_cells();
    let n = base().mesh.cell_count as usize;
    let stray = (0..n).filter(|&c| painted().cells.pinned_mask[c] & PIN_BIOME != 0 && !cells.contains(&(c as u32))).count();
    assert_eq!(stray, 0);
}

#[test]
fn paint_does_not_change_the_land() {
    assert_eq!(land_fingerprint(painted()), land_fingerprint(base()));
}

#[test]
fn paint_survives_the_width_rerun_unchanged() {
    let mut world = painted().clone();
    rescale_world_state(&mut world, 3_000.0);
    assert_eq!(world.cells.biome_id, painted().cells.biome_id, "Width does not re-run biomes");
    assert_paint_held(&world);
    assert_eq!(land_fingerprint(&world), land_fingerprint(painted()), "the fingerprint ignores coordinates");
}

#[test]
fn paint_survives_a_climate_change() {
    let mut world = painted().clone();
    recompute_world_climate(&mut world, None, Some(6.0));
    assert_ne!(world.cells.biome_id, painted().cells.biome_id, "the climate change moved other biomes");
    assert_paint_held(&world);
}

/// Asserts `record` is orphaned and the world generated with it is the unpainted one.
fn assert_orphaned(record: WorldEdit) {
    let (world, orphaned) = generate(&[record]);
    assert_eq!(orphaned, vec![0]);
    assert!(bytes(&world) == bytes(base()), "an orphaned paint record changes nothing");
}

#[test]
fn paint_made_for_other_land_is_orphaned() {
    assert_orphaned(WorldEdit::PaintBiome { land: "0123456789abcdef".to_owned(), cells: painted_cells(), biomes: painted_biomes() });
}

#[test]
fn paint_on_a_cell_the_world_lacks_is_orphaned() {
    let cell = base().mesh.cell_count;
    assert_orphaned(WorldEdit::PaintBiome { land: land_fingerprint(base()), cells: vec![cell], biomes: vec![biome(Biome::Desert)] });
}

#[test]
fn paint_with_a_water_or_unknown_biome_is_orphaned() {
    let cell = painted_cells()[0];
    for b in [biome(Biome::Ocean), biome(Biome::Lake), BIOMES.len() as u8] {
        let record = WorldEdit::PaintBiome { land: land_fingerprint(base()), cells: vec![cell], biomes: vec![b] };
        let (_, orphaned) = generate(&[record]);
        assert_eq!(orphaned, vec![0], "biome {b}");
    }
}

#[test]
fn a_list_of_paint_and_renames_reports_each_record_by_its_place_in_the_list() {
    let rename = |id: u32, was: &str, name: &str| WorldEdit::Rename { entity: RenameEntity::Polity, id, was: was.to_owned(), name: name.to_owned() };
    // The first country renamed (guarded by its name in `world`), and a rename of no country.
    let renames = |world: &WorldState| {
        let first = &world.polities[0];
        [rename(first.id, &first.name, "Aldmoor"), rename(first.id + 1, "No Such Realm", "Nowhere")]
    };

    let [first, none] = renames(painted());
    let (world, orphaned) = generate(&[paint(), first, none]);
    assert_eq!(orphaned, vec![2], "the paint and the first rename apply");
    assert_paint_held(&world);
    assert_eq!(world.polities[0].name, "Aldmoor");

    let other_land = WorldEdit::PaintBiome { land: "0123456789abcdef".to_owned(), cells: painted_cells(), biomes: painted_biomes() };
    let [first, none] = renames(base());
    let (world, orphaned) = generate(&[other_land, first, none]);
    assert_eq!(orphaned, vec![0, 2], "paint for other land is dropped; the rename of the unpainted world applies");
    assert_eq!(world.polities[0].name, "Aldmoor");
}
