/**
 * Biome paint packed for a save file (issue #23). A paint record lists the painted cells in rising
 * order and one biome for each; written out as JSON numbers that is fifteen bytes a cell. Packed,
 * the cells are runs of neighbouring ids or one bit per cell, whichever is smaller, and the biomes
 * are runs of one biome, half a byte each, or a byte each.
 */
import { MAX_PAINTED_CELLS } from '../world-edits.js';
import { CodecError, Reader, varuintSize, Writer } from './bytes.js';

/** The cells a paint record paints, rising, and the biome of each. */
export interface Paint {
  cells: number[];
  biomes: number[];
}

const CELL_RUNS = 0;
const CELL_MAP = 1;
const BIOME_RUNS = 0;
const BIOME_HALVES = 1;
const BIOME_BYTES = 2;
const MAX_CELL = 0xffffffff;

/** `[first, length]` for each stretch of `values` that `joins` its neighbour. */
function runsOf(values: readonly number[], joins: (prev: number, next: number) => boolean): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = 0; i < values.length; ) {
    let j = i + 1;
    while (j < values.length && joins(values[j - 1]!, values[j]!)) j++;
    runs.push([values[i]!, j - i]);
    i = j;
  }
  return runs;
}

function writeCells(w: Writer, cells: readonly number[]): void {
  const runs = runsOf(cells, (prev, next) => next === prev + 1);
  let asRuns = 0;
  let end = 0;
  for (const [first, length] of runs) {
    asRuns += varuintSize(first - end) + varuintSize(length);
    end = first + length;
  }
  const first = cells[0]!;
  const span = cells[cells.length - 1]! - first + 1;
  if (asRuns <= varuintSize(first) + varuintSize(span) + Math.ceil(span / 8)) {
    w.u8(CELL_RUNS);
    end = 0;
    for (const [start, length] of runs) {
      w.varuint(start - end);
      w.varuint(length);
      end = start + length;
    }
    return;
  }
  w.u8(CELL_MAP);
  w.varuint(first);
  w.varuint(span);
  const map = new Uint8Array(Math.ceil(span / 8));
  for (const cell of cells) map[(cell - first) >> 3]! |= 1 << ((cell - first) & 7);
  w.bytes(map);
}

function writeBiomes(w: Writer, biomes: readonly number[]): void {
  const runs = runsOf(biomes, (prev, next) => next === prev);
  const asRuns = runs.reduce((size, [, length]) => size + 1 + varuintSize(length), 0);
  const halves = biomes.every((b) => b < 16) ? Math.ceil(biomes.length / 2) : Infinity;
  if (asRuns <= Math.min(halves, biomes.length)) {
    w.u8(BIOME_RUNS);
    for (const [biome, length] of runs) {
      w.u8(biome);
      w.varuint(length);
    }
  } else if (halves < biomes.length) {
    w.u8(BIOME_HALVES);
    for (let i = 0; i < biomes.length; i += 2) w.u8(biomes[i]! | ((biomes[i + 1] ?? 0) << 4));
  } else {
    w.u8(BIOME_BYTES);
    w.bytes(Uint8Array.from(biomes));
  }
}

/** Packs a paint record's cells and biomes (a valid record: rising cells, a biome for each). */
export function packPaint(paint: Paint): Uint8Array {
  const w = new Writer();
  w.varuint(paint.cells.length);
  writeCells(w, paint.cells);
  writeBiomes(w, paint.biomes);
  return w.finish().slice();
}

function readCellRuns(r: Reader, count: number): number[] {
  const cells: number[] = [];
  let end = 0;
  while (cells.length < count) {
    const first = end + r.varuint();
    const length = r.varuint();
    if (length === 0 || length > count - cells.length || first + length - 1 > MAX_CELL) throw new CodecError('a run of cells is out of range');
    for (let i = 0; i < length; i++) cells.push(first + i);
    end = first + length;
  }
  return cells;
}

function readCellMap(r: Reader, count: number): number[] {
  const first = r.varuint();
  const span = r.varuint();
  if (span === 0 || first + span - 1 > MAX_CELL) throw new CodecError('a cell map is out of range');
  const map = r.bytes(Math.ceil(span / 8));
  const cells: number[] = [];
  for (let i = 0; i < map.length * 8; i++) {
    if ((map[i >> 3]! & (1 << (i & 7))) === 0) continue;
    if (i >= span || cells.length === count) throw new CodecError('a cell map marks cells it should not');
    cells.push(first + i);
  }
  if (cells.length !== count) throw new CodecError('a cell map marks too few cells');
  return cells;
}

function readBiomes(r: Reader, count: number): number[] {
  const layout = r.u8();
  if (layout === BIOME_BYTES) return Array.from(r.bytes(count));
  const biomes: number[] = [];
  if (layout === BIOME_HALVES) {
    const halves = r.bytes(Math.ceil(count / 2));
    for (let i = 0; i < count; i++) biomes.push((halves[i >> 1]! >> ((i & 1) * 4)) & 15);
    if (count % 2 === 1 && halves[halves.length - 1]! >> 4 !== 0) throw new CodecError('biomes past the last cell');
    return biomes;
  }
  if (layout !== BIOME_RUNS) throw new CodecError('unknown biome layout');
  while (biomes.length < count) {
    const biome = r.u8();
    const length = r.varuint();
    if (length === 0 || length > count - biomes.length) throw new CodecError('a run of biomes is the wrong length');
    for (let i = 0; i < length; i++) biomes.push(biome);
  }
  return biomes;
}

/** The paint `packPaint` packed. Throws `CodecError` for any other bytes. */
export function unpackPaint(bytes: Uint8Array): Paint {
  const r = new Reader(bytes);
  const count = r.varuint();
  if (count === 0 || count > MAX_PAINTED_CELLS) throw new CodecError('a paint of no cells, or of too many');
  const layout = r.u8();
  if (layout !== CELL_RUNS && layout !== CELL_MAP) throw new CodecError('unknown cell layout');
  const cells = layout === CELL_RUNS ? readCellRuns(r, count) : readCellMap(r, count);
  const biomes = readBiomes(r, count);
  if (!r.done()) throw new CodecError('bytes after the end of the paint');
  return { cells, biomes };
}
