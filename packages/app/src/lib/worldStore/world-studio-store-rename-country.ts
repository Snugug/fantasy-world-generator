// `worldStudioStoreRenameCountry` and what goes with it.
import { cleanName, withoutRename, withRename, type WorldEdit } from '@fantasy-maps/core';
import type { WorldSummary } from '../../worker/protocol.js';
import { canonicalJson } from '../../worker/world-stages.js';
import { requestFor, type PipelineRequestBody } from '../persistence/recipe.js';
import { worldRecipeSlice } from '../persistence/slices/index.js';
import type { WorldSettings } from '../persistence/slices/world-settings.js';

/** What renaming needs of the studio store. */
export interface RenameStore {
  isGenerating: boolean;
  builtSettings: WorldSettings | null;
  summary: Pick<WorldSummary, 'meta' | 'polities'> | null;
  postPipeline(req: PipelineRequestBody, record?: boolean): void;
}

/** The name country `polityId` was generated with when the name shown is a rename, else null. */
export function renamedFrom(summary: RenameStore['summary'], polityId: number): string | null {
  const record = summary?.meta.finishEdits?.find((e) => e.kind === 'rename' && e.id === polityId);
  return record?.kind === 'rename' ? record.was : null;
}

/**
 * Names country `polityId` `rawName` (trimmed): the rename joins the recipe, and the worker is
 * asked for the same world with it. The country's generated name, or no name, removes its rename.
 * A name that cannot be stored, one that changes nothing, or a rename while a world is being made
 * does nothing. The generated name is read from the world on screen, so a rename the world could
 * not take (its country was generated under another name) is replaced, not kept.
 */
export function renameCountry(self: RenameStore, polityId: number, rawName: string): void {
  const recipe = worldRecipeSlice.value;
  const shown = self.summary?.polities.find((p) => p.id === polityId);
  if (self.isGenerating || !recipe || !shown || !self.builtSettings) return;
  const was = renamedFrom(self.summary, polityId) ?? shown.name;
  let edits: WorldEdit[];
  if (rawName.trim() === '') {
    edits = withoutRename(recipe.edits, polityId);
  } else {
    const name = cleanName(rawName);
    if (name === null) return;
    edits = withRename(recipe.edits, { id: polityId, was, name });
  }
  if (canonicalJson(edits) === canonicalJson(recipe.edits)) return;
  worldRecipeSlice.set({ base: recipe.base, edits });
  self.postPipeline(requestFor('edit', self.builtSettings, edits), false);
}
