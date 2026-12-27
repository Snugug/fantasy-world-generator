/**
 * The hand edits stored with a world's settings (`recipe.edits`), as a canonical list: at most one
 * paint record, first; then the renames by country id, each country once. One list per set of
 * edits, so the same settings and edits always name the same world. The Rust generator checks the
 * same rules (`validate_edits`); both are held to `test/fixtures/world-edits.ts`.
 */
import type { WorldEdit } from './generated/index.js';

export type RenameEdit = Extract<WorldEdit, { kind: 'rename' }>;
export type PaintBiomeEdit = Extract<WorldEdit, { kind: 'paintBiome' }>;

/** The most `rename` records a list may hold. */
export const MAX_RENAME_EDITS = 4096;
/** The longest name a rename may give, in characters. */
export const MAX_NAME_LENGTH = 64;

const CONTROL = /\p{Cc}/u;
const isUint = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** `raw` trimmed, or null when it cannot be stored as a name. */
export function cleanName(raw: string): string | null {
  const name = raw.trim();
  const length = [...name].length;
  return length === 0 || length > MAX_NAME_LENGTH || CONTROL.test(name) ? null : name;
}

function isRename(v: Record<string, unknown>): boolean {
  return (
    v.entity === 'polity' &&
    isUint(v.id, 0xffffffff) &&
    typeof v.was === 'string' &&
    typeof v.name === 'string' &&
    cleanName(v.name) === v.name &&
    v.name !== v.was
  );
}

function isPaint(v: Record<string, unknown>): boolean {
  const { cells, biomes } = v;
  if (typeof v.land !== 'string' || !Array.isArray(cells) || !Array.isArray(biomes)) return false;
  if (cells.length === 0 || cells.length !== biomes.length) return false;
  if (!biomes.every((b) => isUint(b, 0xff))) return false;
  return cells.every((c, i) => isUint(c, 0xffffffff) && (i === 0 || (cells[i - 1] as number) < c));
}

/** Whether `value` is a valid canonical edit list. */
export function isWorldEdits(value: unknown): value is WorldEdit[] {
  if (!Array.isArray(value)) return false;
  let renames = 0;
  let lastId = -1;
  for (const [i, edit] of value.entries()) {
    if (typeof edit !== 'object' || edit === null) return false;
    const v = edit as Record<string, unknown>;
    if (v.kind === 'paintBiome') {
      if (i !== 0 || !isPaint(v)) return false;
    } else if (v.kind === 'rename') {
      if (!isRename(v) || (v.id as number) <= lastId) return false;
      lastId = v.id as number;
      renames++;
    } else return false;
  }
  return renames <= MAX_RENAME_EDITS;
}

/** `edits` without the rename of country `id`. */
export function withoutRename(edits: readonly WorldEdit[], id: number): WorldEdit[] {
  return edits.filter((e) => !(e.kind === 'rename' && e.id === id));
}

/**
 * `edits` with country `id`, generated as `was`, named `name`: replaces the rename the country
 * has, and drops it when `name` is the generated name.
 */
export function withRename(edits: readonly WorldEdit[], rename: { id: number; was: string; name: string }): WorldEdit[] {
  const rest = withoutRename(edits, rename.id);
  if (rename.name === rename.was) return rest;
  const record: RenameEdit = { kind: 'rename', entity: 'polity', id: rename.id, was: rename.was, name: rename.name };
  const at = rest.findIndex((e) => e.kind === 'rename' && e.id > rename.id);
  return at < 0 ? [...rest, record] : [...rest.slice(0, at), record, ...rest.slice(at)];
}

/** The edits generation needs (paint) and the ones applied to the finished world (renames). */
export function splitEdits(edits: readonly WorldEdit[]): { generation: WorldEdit[]; finish: WorldEdit[] } {
  return { generation: edits.filter((e) => e.kind === 'paintBiome'), finish: edits.filter((e) => e.kind === 'rename') };
}
