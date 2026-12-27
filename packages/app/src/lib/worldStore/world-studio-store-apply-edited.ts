// Showing a hand edit on the world already on screen: `postEdit`, and the worker's two answers.
import type { WorldEdit } from '@fantasy-maps/core';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../../worker/protocol.js';
import { generationKey, requestFor, type PipelineRequestBody } from '../persistence/recipe.js';
import { worldRecipeSlice } from '../persistence/slices/index.js';
import type { WorldSettings } from '../persistence/slices/world-settings.js';

/** What showing an edit needs of the studio store. */
export interface EditStore {
  isGenerating: boolean;
  builtSettings: WorldSettings | null;
  summary: WorldSummary | null;
  nextRequestId: number;
  /** The `editInPlace` request the studio waits on; -1 when none. */
  activeEditRequestId: number;
  worker: { crashed: boolean };
  post(msg: WorkerRequest): void;
  postPipeline(req: PipelineRequestBody, record?: boolean): void;
}

/** Builds the recipe's world with its edits: the loading overlay shows, as for any build. */
function buildWithEdits(self: EditStore): void {
  const recipe = worldRecipeSlice.value;
  if (!recipe || !self.builtSettings) return;
  self.postPipeline(requestFor('edit', self.builtSettings, recipe.edits), false);
}

/**
 * Shows the recipe's world with the hand edits `edits` (already recorded in the recipe). The
 * worker is asked to change the world on screen where it is; the map is not rebuilt and no
 * loading overlay shows. With the worker down, the world is built instead.
 */
export function postEdit(self: EditStore, edits: readonly WorldEdit[]): void {
  const recipe = worldRecipeSlice.value;
  if (!recipe) return;
  if (self.worker.crashed) return buildWithEdits(self);
  const requestId = self.nextRequestId++;
  self.activeEditRequestId = requestId;
  self.post({ type: 'editInPlace', requestId, cacheKey: generationKey(recipe), edits: [...edits] });
}

/** An `edited` reply: the names shown become the world's. Nothing else about the world changed. */
export function applyEdited(self: EditStore, msg: Extract<WorkerResponse, { type: 'edited' }>): void {
  if (msg.requestId !== self.activeEditRequestId || self.isGenerating || !self.summary) return;
  self.summary = { ...self.summary, ...msg.summary };
}

/** An `editRefused` reply: the worker does not show the recipe's world, so it is built. */
export function editRefused(self: EditStore, msg: Extract<WorkerResponse, { type: 'editRefused' }>): void {
  if (msg.requestId !== self.activeEditRequestId || self.isGenerating) return;
  buildWithEdits(self);
}
