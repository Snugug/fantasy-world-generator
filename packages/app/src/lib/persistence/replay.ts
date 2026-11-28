import { builtSettingsOf, requestFor, type PipelineRequestBody } from './recipe';
import type { WorldRecipe } from './slices/world-recipe';

/**
 * The requests that rebuild `recipe`: one generate of the settings its world is built with.
 * Identical settings make the identical world, so nothing else is replayed.
 */
export function replaySteps(recipe: WorldRecipe): [PipelineRequestBody] {
  return [requestFor('generate', builtSettingsOf(recipe) ?? recipe.base)];
}
