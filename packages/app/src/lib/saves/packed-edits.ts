/**
 * A recipe's edits as a save file holds them. Biome paint is written packed (`packPaint`, as
 * base64 text) in place of its cell and biome lists, which as JSON numbers are megabytes for a
 * large painted world; everything else is written as it is.
 */
import { packPaint, unpackPaint, type WorldEdit } from '@fantasy-maps/core';

/** The longest packed paint text read: forty times what the largest world, painted cell by cell, packs to. */
const MAX_PACKED_TEXT = 8 * 1024 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const PACKED_KEYS = ['kind', 'land', 'packed'];

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Whether `edits` hold paint, which only a version 3 file can carry packed. */
export function hasPaint(edits: readonly WorldEdit[]): boolean {
  return edits.some((edit) => edit.kind === 'paintBiome');
}

/** `edits` as written to a file: paint packed. */
export function packEdits(edits: readonly WorldEdit[]): unknown[] {
  return edits.map((edit) =>
    edit.kind === 'paintBiome' ? { kind: edit.kind, land: edit.land, packed: toBase64(packPaint(edit)) } : edit,
  );
}

/** The paint record a packed one stands for, or null when it is not a readable packed record. */
function unpackOne(record: Record<string, unknown>): unknown {
  const keys = Object.keys(record);
  if (keys.length !== PACKED_KEYS.length || !PACKED_KEYS.every((k) => Object.hasOwn(record, k))) return null;
  const { packed } = record;
  if (typeof packed !== 'string' || packed.length === 0 || packed.length > MAX_PACKED_TEXT || !BASE64.test(packed)) return null;
  try {
    const { cells, biomes } = unpackPaint(fromBase64(packed));
    return { kind: record.kind, land: record.land, cells, biomes };
  } catch {
    return null;
  }
}

/**
 * A file's edit list with its packed paint unpacked, or null when a packed record is damaged or
 * out of place. A list holds at most one paint record, first, so that is the only one unpacked:
 * a file cannot ask for a second.
 */
export function unpackEdits(raw: readonly unknown[]): unknown[] | null {
  const out: unknown[] = [];
  for (const [i, item] of raw.entries()) {
    const packed = typeof item === 'object' && item !== null && 'packed' in item;
    const edit = !packed ? item : i === 0 ? unpackOne(item as Record<string, unknown>) : null;
    if (edit === null && packed) return null;
    out.push(edit);
  }
  return out;
}
