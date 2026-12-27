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
/** The longest generated name (`was`) a rename may record, in characters. */
export const MAX_GENERATED_NAME_LENGTH = 256;
/** The most cells one paint record may paint. */
export const MAX_PAINTED_CELLS = 4_194_304;

const LAND = /^[0-9a-f]{16}$/;
const RENAME_KEYS = ['kind', 'entity', 'id', 'was', 'name'];
const PAINT_KEYS = ['kind', 'land', 'cells', 'biomes'];
/** Whether `v` holds exactly the fields `keys`: a record carries nothing of another kind. */
const hasOnly = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => k in v);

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
    hasOnly(v, RENAME_KEYS) &&
    v.entity === 'polity' &&
    isUint(v.id, 0xffffffff) &&
    typeof v.was === 'string' &&
    [...v.was].length <= MAX_GENERATED_NAME_LENGTH &&
    typeof v.name === 'string' &&
    cleanName(v.name) === v.name &&
    v.name !== v.was
  );
}

function isPaint(v: Record<string, unknown>): boolean {
  const { cells, biomes } = v;
  if (!hasOnly(v, PAINT_KEYS) || typeof v.land !== 'string' || !LAND.test(v.land)) return false;
  if (!Array.isArray(cells) || !Array.isArray(biomes)) return false;
  if (cells.length === 0 || cells.length > MAX_PAINTED_CELLS || cells.length !== biomes.length) return false;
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

/** `edits` with its paint record replaced by one painting `painted` (cell → biome); none when `painted` is empty. */
function withPaintRecord(edits: readonly WorldEdit[], land: string, painted: ReadonlyMap<number, number>): WorldEdit[] {
  const rest = edits.filter((e) => e.kind !== 'paintBiome');
  if (painted.size === 0) return rest;
  const cells = [...painted.keys()].sort((a, b) => a - b);
  return [{ kind: 'paintBiome', land, cells, biomes: cells.map((c) => painted.get(c)!) }, ...rest];
}

/** The paint in `edits` as cell → biome, when it is for `land` (any land when not given). */
function paintOf(edits: readonly WorldEdit[], land?: string): { land: string; painted: Map<number, number> } | null {
  const record = edits.find((e): e is PaintBiomeEdit => e.kind === 'paintBiome');
  if (!record || (land !== undefined && record.land !== land)) return null;
  return { land: record.land, painted: new Map(record.cells.map((c, i) => [c, record.biomes[i]!])) };
}

/**
 * `edits` with `cells` of the land fingerprinted `land` painted `biome`, over whatever paint
 * those cells had. Paint the list holds for other land is replaced: it cannot apply to this one.
 */
export function withPaint(edits: readonly WorldEdit[], land: string, cells: readonly number[], biome: number): WorldEdit[] {
  const painted = paintOf(edits, land)?.painted ?? new Map<number, number>();
  for (const c of cells) painted.set(c, biome);
  return withPaintRecord(edits, land, painted);
}

/** `edits` with the paint on `cells` removed; the paint record goes with its last cell. */
export function withoutPaint(edits: readonly WorldEdit[], cells: readonly number[]): WorldEdit[] {
  const paint = paintOf(edits);
  if (!paint) return [...edits];
  for (const c of cells) paint.painted.delete(c);
  return withPaintRecord(edits, paint.land, paint.painted);
}

/** The edits generation needs (paint) and the ones applied to the finished world (renames). */
export function splitEdits(edits: readonly WorldEdit[]): { generation: WorldEdit[]; finish: WorldEdit[] } {
  return { generation: edits.filter((e) => e.kind === 'paintBiome'), finish: edits.filter((e) => e.kind === 'rename') };
}
