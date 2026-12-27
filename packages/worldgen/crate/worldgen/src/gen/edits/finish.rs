//! Finish edits: the edits applied to a finished world, after every generation step. They feed
//! no step, so they set no pin, and the world records which ones it carries.

use crate::core::{EditReport, WorldEdit, WorldState};

fn rename_if(state: &mut WorldState, id: u32, from: &str, to: &str) -> bool {
    match state.polities.iter_mut().find(|p| p.id == id) {
        Some(polity) if polity.name == from => {
            polity.name = to.to_owned();
            true
        }
        _ => false,
    }
}

/// The report of `set_finish_edits(state, wanted)` when it would change nothing (the world
/// already carries exactly the renames of `wanted` that can apply), else `None`. Reads only, so
/// it can be asked of a world that is shared.
pub fn finish_edits_settled(state: &WorldState, wanted: &[WorldEdit]) -> Option<EditReport> {
    let carried = state.meta.finish_edits.as_deref().unwrap_or_default();
    let generated_name = |id: u32| -> Option<&str> {
        let current = state.polities.iter().find(|p| p.id == id)?.name.as_str();
        let restored = carried.iter().find_map(|e| match e {
            WorldEdit::Rename { id: carried_id, was, name, .. } if *carried_id == id && name == current => Some(was.as_str()),
            _ => None,
        });
        Some(restored.unwrap_or(current))
    };
    let mut applied = Vec::new();
    let mut report = EditReport::default();
    for (i, edit) in wanted.iter().enumerate() {
        if let WorldEdit::Rename { id, was, .. } = edit {
            if generated_name(*id) == Some(was.as_str()) {
                applied.push(edit);
            } else {
                report.orphaned.push(i as u32);
            }
        }
    }
    (applied.len() == carried.len() && applied.iter().zip(carried).all(|(a, c)| *a == c)).then_some(report)
}

/// Moves `state` from the finish edits it carries to `wanted`: gives back the generated name of
/// every country still holding a recorded edit's name, then names each wanted country whose
/// generated name is the record's `was`. Paint records in `wanted` are not finish edits and are
/// passed over. Returns the indexes in `wanted` of the renames that did not apply.
pub fn set_finish_edits(state: &mut WorldState, wanted: &[WorldEdit]) -> EditReport {
    for edit in state.meta.finish_edits.take().unwrap_or_default() {
        if let WorldEdit::Rename { id, was, name, .. } = edit {
            rename_if(state, id, &name, &was);
        }
    }
    let mut applied = Vec::new();
    let mut report = EditReport::default();
    for (i, edit) in wanted.iter().enumerate() {
        if let WorldEdit::Rename { id, was, name, .. } = edit {
            if rename_if(state, *id, was, name) {
                applied.push(edit.clone());
            } else {
                report.orphaned.push(i as u32);
            }
        }
    }
    state.meta.finish_edits = (!applied.is_empty()).then_some(applied);
    report
}
