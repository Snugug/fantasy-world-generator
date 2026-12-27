/** The Rust edit validator (through WASM) and the TypeScript one agree on every fixture (#44). */
import { describe, expect, it } from 'vitest';
import type { WorldEdit } from '@fantasy-maps/core';
import { validateEditsWasm } from '@fantasy-maps/worldgen';
import { EDIT_FIXTURES } from '../../core/test/fixtures/world-edits.js';

describe('edit validation in Rust', () => {
  it.each(EDIT_FIXTURES)('$name: valid = $valid', ({ edits, valid }) => {
    expect(validateEditsWasm(edits as WorldEdit[]) === null).toBe(valid);
  });
});
