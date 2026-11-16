import { generateRequestFor, type PipelineRequestBody } from './recipe';
import type { WorldRecipe } from './slices/world-recipe';

type GenerateStep = Extract<PipelineRequestBody, { type: 'generate' }>;
type EditStep = Exclude<PipelineRequestBody, { type: 'generate' }>;

/**
 * The requests that rebuild `recipe`: its base generate, then every edit in order
 * (unmerged, so the world is bit-identical). Only the last step's world is shown,
 * so every earlier step sets `deferBuild` and the worker builds tiles and the
 * spatial index once per restore instead of once per step.
 */
export function replaySteps(recipe: WorldRecipe): [GenerateStep, ...EditStep[]] {
  const last = recipe.edits.length;
  const defer = (i: number) => (i < last ? { deferBuild: true as const } : {});
  return [
    { ...generateRequestFor(recipe.base), ...defer(0) },
    ...recipe.edits.map((edit, i): EditStep => ({ ...edit, ...defer(i + 1) })),
  ];
}
