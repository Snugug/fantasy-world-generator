// `worldStudioStoreRenameCountry` and what goes with it.
import { cleanName, withoutRename, withRename, type WorldEdit } from '@fantasy-maps/core';
import type { WorldSummary } from '../../worker/protocol.js';
import { canonicalJson } from '../../worker/world-stages.js';
import { worldRecipeSlice } from '../persistence/slices/index.js';
import type { WorldSettings } from '../persistence/slices/world-settings.js';

/** What renaming needs of the studio store. */
export interface RenameStore {
  isGenerating: boolean;
  builtSettings: WorldSettings | null;
  summary: Pick<WorldSummary, 'meta' | 'polities'> | null;
  /** Shows the recipe's world with these edits (`postEdit`). */
  postEdit(edits: readonly WorldEdit[]): void;
}

/** The name country `polityId` was generated with when the name shown is a rename, else null. */
export function renamedFrom(summary: RenameStore['summary'], polityId: number): string | null {
  const record = summary?.meta.finishEdits?.find((e) => e.kind === 'rename' && e.id === polityId);
  return record?.kind === 'rename' ? record.was : null;
}

/**
 * Names country `polityId` `rawName` (trimmed): the rename joins the recipe, and the world on
 * screen is shown with it. The country's generated name, or no name, removes its rename.
 * A name that cannot be stored, one that changes nothing, or a rename while a world is being made
 * does nothing: a rename the recipe holds that this world could not take (its country was
 * generated under another name) is then kept, for the world it was made on. The generated name
 * is read from the world on screen, so a new name replaces such a rename.
 */
export function renameCountry(self: RenameStore, polityId: number, rawName: string): void {
  const recipe = worldRecipeSlice.value;
  const shown = self.summary?.polities.find((p) => p.id === polityId);
  if (self.isGenerating || !recipe || !shown || !self.builtSettings) return;
  const generated = renamedFrom(self.summary, polityId);
  const was = generated ?? shown.name;
  let edits: WorldEdit[];
  if (rawName.trim() === '') {
    // Nothing to give back to a country that shows its generated name.
    if (generated === null) return;
    edits = withoutRename(recipe.edits, polityId);
  } else {
    const name = cleanName(rawName);
    // The name it already shows changes nothing: the field was opened and left.
    if (name === null || name === shown.name) return;
    edits = withRename(recipe.edits, { id: polityId, was, name });
  }
  if (canonicalJson(edits) === canonicalJson(recipe.edits)) return;
  worldRecipeSlice.set({ base: recipe.base, edits });
  self.postEdit(edits);
}
