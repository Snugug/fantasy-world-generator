// `pickParadigmForHearth`, `rollLevers`.
import { DEFAULT_EXCLUSIVITY, DEFAULT_OUTREACH, NON_MYSTERY_FORMS, settlementHasHarbor } from './ecological-compatibility.js';
import {
  type Biome,
  BIOMES,
  type Polity,
  type PolityRegime,
  type Prng,
  type ReligionExclusivity,
  type ReligionForm,
  type ReligionOutreach,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';

export function pickParadigmForHearth(
  state: WorldState,
  hearth: Settlement,
  polity: Polity | undefined,
  existingCounts: Map<ReligionForm, number>,
  rng: Prng,
): ReligionForm {
  const biome = BIOMES[state.cells.biomeId[hearth.cellId]!] as Biome;
  const elev = state.cells.elevationMeters[hearth.cellId] ?? 0;
  const flux = state.cells.runoffFlux[hearth.cellId] ?? 0;
  const regime: PolityRegime | undefined = polity?.regime;

  const weights: Record<ReligionForm, number> = {
    pantheon: 1.5,
    sovereign: 1.4,
    animism: 1.0,
    veneration: 1.1,
    patron: 0.9,
    discipline: 1.0,
    communion: 0.75,
    mystery: 0,
  };

  if (regime === 'theocracy') {
    weights.sovereign += 1.6;
    weights.patron += 0.9;
  } else if (regime === 'monarchy' || regime === 'stratocracy') {
    weights.sovereign += 0.5;
    weights.patron += 0.4;
    weights.veneration += 0.35;
  } else if (regime === 'republic' || regime === 'oligarchy' || regime === 'confederation') {
    weights.pantheon += 0.7;
    weights.discipline += 0.4;
    weights.communion += 0.35;
  } else if (regime === 'magocracy') {
    weights.discipline += 0.9;
    weights.communion += 0.85;
    weights.patron += 0.5;
  }

  if (
    biome === 'temperate-deciduous-forest' ||
    biome === 'temperate-rainforest' ||
    biome === 'tropical-rainforest' ||
    biome === 'boreal-forest' ||
    biome === 'wetland' ||
    flux >= 10
  ) {
    weights.animism += 1.2;
  } else if (biome === 'desert' || biome === 'tundra' || biome === 'ice') {
    weights.animism *= 0.55;
  }
  if (elev >= 600 || biome === 'alpine') {
    weights.discipline += 1.1;
    weights.animism += 0.6;
    weights.patron += 0.4;
  }
  if (settlementHasHarbor(state, hearth)) {
    weights.pantheon += 0.5;
    weights.patron += 0.35;
  }
  if (hearth.administrativeTier === 'none' || hearth.administrativeTier === 'municipal') {
    weights.veneration += 0.6;
    weights.animism += 0.5;
  }

  // Encourage variety across the world so worlds showcase multiple distinct paradigms
  let total = 0;
  const adjusted: Array<{ form: ReligionForm; w: number }> = [];
  for (const form of NON_MYSTERY_FORMS) {
    const count = existingCounts.get(form) ?? 0;
    const diversityFactor = count === 0 ? 1.55 : 1 / (1 + count * 1.15);
    const w = Math.max(0.05, weights[form] * diversityFactor);
    adjusted.push({ form, w });
    total += w;
  }

  let roll = rng.next() * total;
  for (const item of adjusted) {
    roll -= item.w;
    if (roll <= 0) return item.form;
  }
  return adjusted[adjusted.length - 1]!.form;
}

export function rollLevers(
  form: ReligionForm,
  rng: Prng,
): { exclusivity: ReligionExclusivity; outreach: ReligionOutreach } {
  let exclusivity = DEFAULT_EXCLUSIVITY[form];
  let outreach = DEFAULT_OUTREACH[form];
  // 15% controlled historical variation
  if (form !== 'mystery' && rng.next() < 0.15) {
    if (exclusivity === 'exclusive') exclusivity = 'pluralist';
    else if (exclusivity === 'pluralist') exclusivity = rng.next() < 0.5 ? 'exclusive' : 'syncretic';
    else exclusivity = 'pluralist';
  }
  if (form !== 'mystery' && form !== 'animism' && form !== 'veneration' && rng.next() < 0.15) {
    if (outreach === 'missionary') outreach = 'communal';
    else if (outreach === 'communal') outreach = rng.next() < 0.6 ? 'missionary' : 'insular';
    else outreach = 'communal';
  }
  return { exclusivity, outreach };
}
