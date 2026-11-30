// `generateSettlementsAndPolities`.
import type { GenerateSettlementsAndPolitiesArgs } from './generate-settlements-and-polities-args.js';
import { settlementsAndPolitiesPlaceCandidateBurg } from './place-candidate-burg.js';
import { settlementsAndPolitiesSettlementsAndPolitiesPart3 } from './settlements-and-polities-part3.js';
import { settlementsAndPolitiesTryPlaceCapital } from './try-place-capital.js';
import type { WorldState } from '@fantasy-maps/core';

export function generateSettlementsAndPolities(state: WorldState): void {
  const args: GenerateSettlementsAndPolitiesArgs = { state };
  const tryPlaceCapitalPart = settlementsAndPolitiesTryPlaceCapital(args);
  const placeCandidateBurgPart = settlementsAndPolitiesPlaceCandidateBurg(args, tryPlaceCapitalPart);
  const settlementsAndPolitiesPart3Part = settlementsAndPolitiesSettlementsAndPolitiesPart3(args, tryPlaceCapitalPart, placeCandidateBurgPart);
}
