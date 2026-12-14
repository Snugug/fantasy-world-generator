import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { LandmassTemplate } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import { decodeJsb, encodeJsb } from '../src/jsb.js';
import initWasm, * as wasm from '../wasm/fmg_wasm.js';

const wasmPath = new URL('../wasm/fmg_wasm_bg.wasm', import.meta.url);

describe('volcanic relief TS vs Rust/WASM parity', () => {
  it.each<LandmassTemplate>(['continents', 'pangea', 'shattered', 'fractious'])(
    '%s produces byte-identical volcano elevationMeters and cells.elevationMeters in TS and WASM',
    async (template) => {
      await initWasm({ module_or_path: fs.readFileSync(wasmPath) });
      const tsState = generateWorld(
        { worldSeed: 2026, template, targetCellCount: 2500 },
        { stopBeforeTransport: true },
      );

      const wasmBytes = wasm.generate_world(
        encodeJsb({ worldSeed: 2026, template, targetCellCount: 2500 }),
        true,
        undefined,
      );
      const wasmState = decodeJsb(wasmBytes) as typeof tsState;

      expect(wasmState.volcanoes.length).toBeGreaterThan(0);
      expect(wasmState.volcanoes.map((v) => ({ id: v.id, kind: v.kind, cellId: v.cellId, elev: v.elevationMeters }))).toEqual(
        tsState.volcanoes.map((v) => ({ id: v.id, kind: v.kind, cellId: v.cellId, elev: v.elevationMeters })),
      );

      let elevDiffs = 0;
      for (let c = 0; c < tsState.mesh.cellCount; c++) {
        if (wasmState.cells.elevationMeters[c] !== tsState.cells.elevationMeters[c]) {
          elevDiffs++;
        }
      }
      expect(elevDiffs).toBe(0);
    },
  );
});
