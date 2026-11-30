import { generateMarkovWord, toRoman } from './generate-polity-name.js';
import type { Namebase, Prng, VolcanoKind } from '@fantasy-maps/core';

/**
 * Generates a culturally matched volcano name from `base` and `kind` with optional `usedNames` deduplication.
 */
export function generateVolcanoName(
  base: Namebase,
  kind: VolcanoKind,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const stem = generateMarkovWord(base, rng);
    let label: string;
    if (kind === 'caldera') {
      const r = rng.next();
      label = r < 0.62 ? `${stem} Caldera` : r < 0.88 ? `${stem} Crater` : `Mount ${stem}`;
    } else if (kind === 'rift-fissure') {
      const r = rng.next();
      label = r < 0.55 ? `${stem} Fissure` : r < 0.85 ? `${stem} Rift` : `${stem} Vent`;
    } else if (kind === 'shield') {
      const r = rng.next();
      label = r < 0.65 ? `Mount ${stem}` : r < 0.88 ? `${stem} Dome` : `${stem} Shield`;
    } else {
      const r = rng.next();
      label = r < 0.68 ? `Mount ${stem}` : r < 0.9 ? `${stem} Peak` : `${stem} Cone`;
    }
    if (!usedNames || !usedNames.has(label)) {
      usedNames?.add(label);
      return label;
    }
  }

  const fallbackStem = generateMarkovWord(base, rng);
  const suffix =
    kind === 'caldera'
      ? 'Caldera'
      : kind === 'rift-fissure'
        ? 'Fissure'
        : kind === 'shield'
          ? 'Dome'
          : 'Peak';
  const useMountPrefix = (kind === 'stratovolcano' || kind === 'shield') && rng.next() < 0.5;
  for (let i = 2; i <= 50; i++) {
    const candidate = useMountPrefix
      ? `Mount ${fallbackStem} ${toRoman(i)}`
      : `${fallbackStem} ${suffix} ${toRoman(i)}`;
    if (!usedNames || !usedNames.has(candidate)) {
      usedNames?.add(candidate);
      return candidate;
    }
  }

  const finalName = useMountPrefix ? `Mount ${fallbackStem}` : `${fallbackStem} ${suffix}`;
  usedNames?.add(finalName);
  return finalName;
}
