import { describe, expect, it } from 'vitest';
import { createPrng } from '@fantasy-maps/core';
import {
  generateMarkovWord,
  generateWorld,
  hitTestWasm,
  renderTemplatePreviewRgba,
  synthesizeSettlementGeometry,
} from '../src/index.js';

describe('@fantasy-maps/worldgen WASM API', () => {
  it('renders deterministic RGBA template previews', () => {
    const a = renderTemplatePreviewRgba('continents', 96, 54, 2026);
    const b = renderTemplatePreviewRgba('continents', 96, 54, 2026);
    const c = renderTemplatePreviewRgba('archipelago', 96, 54, 2026);
    expect(a).toBeInstanceOf(Uint8ClampedArray);
    expect(a.length).toBe(96 * 54 * 4);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    // Alpha channel is fully opaque
    expect(a[3]).toBe(255);
  });

  it('generates unique Markov words from a world namebase', () => {
    const world = generateWorld({ worldSeed: 2026, targetCellCount: 1500, polityCount: 4, settlementCount: 15 });
    const nb = world.namebases[0]!;
    const rng = createPrng(42);
    const used = new Set<string>();
    const w1 = generateMarkovWord(nb, rng, used);
    const w2 = generateMarkovWord(nb, rng, used);
    expect(w1.length).toBeGreaterThan(0);
    expect(w2.length).toBeGreaterThan(0);
    expect(w1).not.toBe(w2);
    expect(used.has(w1)).toBe(true);
    expect(used.has(w2)).toBe(true);

    const city = synthesizeSettlementGeometry(world, world.settlements[0]!);
    expect(city.buildings.length).toBeGreaterThan(0);

    const cap = world.settlements.find((s) => s.administrativeTier === 'capital') ?? world.settlements[0]!;
    const hit1 = hitTestWasm(world, cap.lon, cap.lat, 5.0) as { settlement?: { id: number } | null };
    expect(hit1.settlement?.id).toBe(cap.id);

    const cloned = structuredClone(world);
    const hit2 = hitTestWasm(cloned, cap.lon, cap.lat, 5.0) as { settlement?: { id: number } | null };
    expect(hit2.settlement?.id).toBe(cap.id);
  });
});
