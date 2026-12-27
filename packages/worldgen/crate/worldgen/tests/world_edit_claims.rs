//! Claims about edit records and the names a world carries (issue #44, design
//! docs/superpowers/specs/2026-12-26-editing-base-design.md): a rename is applied after generation,
//! is guarded by the generated name, sets no pin, and never reaches a generation re-run.
//!
//! One 2,000-cell world is generated once and shared; the Width test re-runs settlements twice.

use fmg_worldgen::core::{validate_edits, EditReport, RenameEntity, WorldEdit, WorldState};
use fmg_worldgen::gen::edits::{finish_edits_settled, set_finish_edits};
use fmg_worldgen::gen::world::recompute_world_climate::rescale_world_state;
use fmg_worldgen::jsb;
use fmg_worldgen::pipeline::{generate_world, generate_world_with_edits, GenerateWorldParams};
use std::sync::OnceLock;

fn base() -> &'static WorldState {
    static WORLD: OnceLock<WorldState> = OnceLock::new();
    WORLD.get_or_init(|| {
        let params = GenerateWorldParams { world_seed: 4401, target_cell_count: Some(2_000), ..Default::default() };
        generate_world(&params, &mut |_, _| {})
    })
}

fn bytes(state: &WorldState) -> Vec<u8> {
    jsb::to_bytes(state).expect("encode world")
}

fn rename(id: u32, was: &str, name: &str) -> WorldEdit {
    WorldEdit::Rename { entity: RenameEntity::Polity, id, was: was.to_owned(), name: name.to_owned() }
}

/// A rename of the world's `nth` country to `name`, guarded by its generated name.
fn rename_nth(nth: usize, name: &str) -> WorldEdit {
    let p = &base().polities[nth];
    rename(p.id, &p.name, name)
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn unedited_world_has_no_finish_edits_key() {
    assert!(!contains(&bytes(base()), b"finishEdits"));
}

#[test]
fn world_with_finish_edits_round_trips_through_jsb() {
    let mut world = base().clone();
    set_finish_edits(&mut world, &[rename_nth(0, "Aldmoor")]);
    let encoded = bytes(&world);
    assert!(contains(&encoded, b"finishEdits"));
    let decoded: WorldState = jsb::from_bytes(&encoded).expect("decode world with finish edits");
    assert_eq!(decoded.meta.finish_edits, world.meta.finish_edits);
    assert_eq!(bytes(&decoded), encoded);
}

#[test]
fn rename_sets_name_without_a_pin() {
    let mut world = base().clone();
    let edit = rename_nth(0, "Aldmoor");
    let report = set_finish_edits(&mut world, std::slice::from_ref(&edit));
    assert!(report.orphaned.is_empty());
    assert_eq!(world.polities[0].name, "Aldmoor");
    assert!(!world.polities[0].pinned);
    assert_eq!(world.meta.finish_edits, Some(vec![edit]));
}

#[test]
fn wrong_was_is_orphaned_and_bytes_are_unedited() {
    let mut world = base().clone();
    let id = world.polities[0].id;
    let report = set_finish_edits(&mut world, &[rename(id, "No Such Realm", "Aldmoor")]);
    assert_eq!(report.orphaned, vec![0]);
    assert_eq!(bytes(&world), bytes(base()));
}

#[test]
fn moving_between_edit_sets_equals_applying_from_unedited() {
    let a = [rename_nth(0, "Aldmoor"), rename_nth(1, "Brinmark")];
    let b = [rename_nth(1, "Caldry")];
    let mut via_a = base().clone();
    set_finish_edits(&mut via_a, &a);
    set_finish_edits(&mut via_a, &b);
    let mut direct = base().clone();
    set_finish_edits(&mut direct, &b);
    assert_eq!(bytes(&via_a), bytes(&direct));
    set_finish_edits(&mut via_a, &[]);
    assert_eq!(bytes(&via_a), bytes(base()));
}

#[test]
fn restore_skips_a_country_that_no_longer_holds_the_name() {
    let mut world = base().clone();
    let id = world.polities[0].id;
    world.meta.finish_edits = Some(vec![rename(id, "Old Generated Name", "A Name Nobody Holds")]);
    set_finish_edits(&mut world, &[]);
    assert_eq!(world.polities[0].name, base().polities[0].name);
    assert_eq!(world.meta.finish_edits, None);
}

#[test]
fn width_rerun_starts_from_generated_names() {
    let width = base().meta.params.map_width_km.expect("width") * 1.5;
    let mut renamed = base().clone();
    set_finish_edits(&mut renamed, &[rename_nth(0, "Free City of Aldmoor")]);
    rescale_world_state(&mut renamed, width);
    let mut plain = base().clone();
    rescale_world_state(&mut plain, width);
    assert_eq!(bytes(&renamed), bytes(&plain));
}

fn paint(cells: &[u32], biomes: &[u8]) -> WorldEdit {
    WorldEdit::PaintBiome { land: "0".repeat(16), cells: cells.to_vec(), biomes: biomes.to_vec() }
}

#[test]
fn validate_accepts_a_canonical_list() {
    let edits = [paint(&[1, 4, 9], &[2, 2, 3]), rename(1, "A", "B"), rename(7, "C", "D")];
    assert_eq!(validate_edits(&edits), Ok(()));
}

#[test]
fn validate_rejects_lists_out_of_order_or_with_repeats() {
    assert!(validate_edits(&[rename(7, "C", "D"), rename(1, "A", "B")]).is_err(), "renames out of id order");
    assert!(validate_edits(&[rename(1, "A", "B"), rename(1, "A", "C")]).is_err(), "two renames of one country");
    assert!(validate_edits(&[rename(1, "A", "B"), paint(&[1], &[2])]).is_err(), "paint after a rename");
    assert!(validate_edits(&[paint(&[1], &[2]), paint(&[2], &[2])]).is_err(), "two paint records");
}

#[test]
fn validate_rejects_bad_names() {
    assert!(validate_edits(&[rename(1, "A", "")]).is_err(), "empty");
    assert!(validate_edits(&[rename(1, "A", " B")]).is_err(), "untrimmed");
    assert!(validate_edits(&[rename(1, "A", &"x".repeat(65))]).is_err(), "65 characters");
    assert_eq!(validate_edits(&[rename(1, "A", &"x".repeat(64))]), Ok(()), "64 characters");
    assert!(validate_edits(&[rename(1, "A", "B\u{7}C")]).is_err(), "control character");
    assert!(validate_edits(&[rename(1, "A", "A")]).is_err(), "same as the generated name");
}

#[test]
fn validate_rejects_too_many_renames() {
    let many: Vec<WorldEdit> = (0..4097).map(|i| rename(i, "A", "B")).collect();
    assert!(validate_edits(&many).is_err());
    assert_eq!(validate_edits(&many[..4096]), Ok(()));
}

#[test]
fn validate_rejects_bad_paint_cells() {
    assert!(validate_edits(&[paint(&[4, 1], &[2, 2])]).is_err(), "cells out of order");
    assert!(validate_edits(&[paint(&[1, 1], &[2, 2])]).is_err(), "a cell twice");
    assert!(validate_edits(&[paint(&[1, 2], &[2])]).is_err(), "lengths differ");
    assert!(validate_edits(&[paint(&[], &[])]).is_err(), "empty record");
}

#[test]
fn generating_with_a_rename_equals_generating_then_renaming() {
    let params = GenerateWorldParams { world_seed: 4401, target_cell_count: Some(2_000), ..Default::default() };
    let edits = [rename_nth(0, "Aldmoor"), rename(9_999, "Nobody", "Nowhere")];
    let (generated, report) = generate_world_with_edits(&params, &edits, &mut |_, _| {});
    let mut renamed = base().clone();
    assert_eq!(report, set_finish_edits(&mut renamed, &edits));
    assert_eq!(report.orphaned, vec![1]);
    assert_eq!(bytes(&generated), bytes(&renamed));
}

#[test]
fn asking_again_for_the_edits_a_world_carries_is_settled_orphans_included() {
    let wanted = [rename_nth(0, "Aldmoor"), rename(9_999, "Nobody", "Nowhere")];
    let mut world = base().clone();
    assert_eq!(finish_edits_settled(&world, &[]), Some(EditReport::default()));
    assert_eq!(finish_edits_settled(&world, &wanted), None);
    let report = set_finish_edits(&mut world, &wanted);
    assert_eq!(finish_edits_settled(&world, &wanted), Some(report));
    assert_eq!(finish_edits_settled(&world, &[rename_nth(0, "Brinmark")]), None);
    assert_eq!(finish_edits_settled(&world, &[]), None);
}
