/**
 * Edit lists with whether they are valid canonical lists. The TypeScript validator
 * (`isWorldEdits`) and the Rust one (`validate_edits`, through WASM) are both held to this table,
 * so the two cannot drift apart.
 */
const rename = (id: number, was: string, name: string) => ({ kind: 'rename', entity: 'polity', id, was, name });
const paint = (cells: number[], biomes: number[]) => ({ kind: 'paintBiome', land: '0'.repeat(16), cells, biomes });

export const EDIT_FIXTURES: readonly { name: string; edits: unknown[]; valid: boolean }[] = [
  { name: 'no edits', edits: [], valid: true },
  { name: 'one rename', edits: [rename(3, 'Aldor', 'Aldmoor')], valid: true },
  { name: 'paint then renames by id', edits: [paint([1, 4, 9], [2, 2, 3]), rename(1, 'A', 'B'), rename(7, 'C', 'D')], valid: true },
  { name: 'a 64-character name', edits: [rename(1, 'A', 'x'.repeat(64))], valid: true },
  { name: 'a name another alphabet', edits: [rename(1, 'A', 'Ærø 東国')], valid: true },
  { name: 'renames out of id order', edits: [rename(7, 'C', 'D'), rename(1, 'A', 'B')], valid: false },
  { name: 'two renames of one country', edits: [rename(1, 'A', 'B'), rename(1, 'A', 'C')], valid: false },
  { name: 'paint after a rename', edits: [rename(1, 'A', 'B'), paint([1], [2])], valid: false },
  { name: 'two paint records', edits: [paint([1], [2]), paint([2], [2])], valid: false },
  { name: 'an empty name', edits: [rename(1, 'A', '')], valid: false },
  { name: 'an untrimmed name', edits: [rename(1, 'A', ' B')], valid: false },
  { name: 'a 65-character name', edits: [rename(1, 'A', 'x'.repeat(65))], valid: false },
  { name: 'a control character', edits: [rename(1, 'A', 'B\u0007C')], valid: false },
  { name: 'a rename to the generated name', edits: [rename(1, 'A', 'A')], valid: false },
  { name: 'painted cells out of order', edits: [paint([4, 1], [2, 2])], valid: false },
  { name: 'a painted cell twice', edits: [paint([1, 1], [2, 2])], valid: false },
  { name: 'cells and biomes of different lengths', edits: [paint([1, 2], [2])], valid: false },
  { name: 'an empty paint record', edits: [paint([], [])], valid: false },
  { name: 'a fractional id', edits: [rename(1.5, 'A', 'B')], valid: false },
  { name: 'a negative cell', edits: [paint([-1], [2])], valid: false },
  { name: 'a biome past a byte', edits: [paint([1], [256])], valid: false },
  { name: 'an unknown kind', edits: [{ kind: 'moveSettlement', id: 1, was: 2, cell: 3 }], valid: false },
  { name: 'a name edged by a byte-order mark', edits: [rename(1, 'A', '\uFEFFB')], valid: false },
  { name: 'a rename with a field of another kind', edits: [{ ...rename(1, 'A', 'B'), cells: 'x' }], valid: false },
  { name: 'paint with a field of another kind', edits: [{ ...paint([1], [2]), id: 3 }], valid: false },
  { name: 'a generated name too long to be one', edits: [rename(1, 'x'.repeat(257), 'B')], valid: false },
  { name: 'a 256-character generated name', edits: [rename(1, 'x'.repeat(256), 'B')], valid: true },
  { name: 'land that is not a fingerprint', edits: [{ ...paint([1], [2]), land: 'not-a-fingerprint' }], valid: false },
  { name: 'land in capitals', edits: [{ ...paint([1], [2]), land: 'ABCDEF0123456789' }], valid: false },
  { name: 'an unknown entity', edits: [{ kind: 'rename', entity: 'culture', id: 1, was: 'A', name: 'B' }], valid: false },
];
