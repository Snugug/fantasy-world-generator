/**
 * World snapshots (issue #23): a whole generated world as a small file that reopens as the same
 * world without generating it.
 *
 * The world is packed in WASM (`fmg_worldgen::snapshot`: values of a kind side by side, numbers as
 * differences, and the mesh and coastlines left out to be rebuilt), then compressed with the
 * platform's own DEFLATE. The file is `"FMW1"`, the packed size, a check of the packed bytes, then
 * the compressed bytes.
 */
import type { WorldState } from '@fantasy-maps/core';
import { getWasm } from './init-wasm.js';
import { decodeWorldFromJsb, handleOf } from './tile-accel.js';

/** Thrown for bytes that are not a snapshot this version reads: another file, damaged, or too large. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MAGIC = [0x46, 0x4d, 0x57, 0x31]; // "FMW1"
const HEADER_BYTES = 12;
/**
 * The most a snapshot may unpack to. A default world packs to about 10 MB; the largest the
 * settings allow has six times the cells, so about 60 MB (an estimate, not measured).
 */
export const MAX_SNAPSHOT_PACKED_BYTES = 192 * 1024 * 1024;

/** FNV-1a (32-bit) of `bytes`: catches a changed byte that still decompresses. */
function checkOf(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i]!, 0x01000193);
  return hash >>> 0;
}

/** Every chunk of `stream` as one array; stops with an error past `limit` bytes. */
async function collect(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new SnapshotError('The snapshot holds more than it says.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const through = (bytes: Uint8Array, stage: CompressionStream | DecompressionStream): ReadableStream<Uint8Array> =>
  new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stage as ReadableWritablePair<Uint8Array, Uint8Array>);

/** `state` as a snapshot file's bytes. */
export async function encodeWorldSnapshot(state: WorldState): Promise<Uint8Array> {
  const packed = handleOf(state).encode_world_snapshot();
  const compressed = await collect(through(packed, new CompressionStream('deflate-raw')), Infinity);
  const out = new Uint8Array(HEADER_BYTES + compressed.length);
  out.set(MAGIC);
  const header = new DataView(out.buffer);
  header.setUint32(4, packed.length, true);
  header.setUint32(8, checkOf(packed), true);
  out.set(compressed, HEADER_BYTES);
  return out;
}

/** Whether `bytes` begin like a snapshot file. */
export function looksLikeWorldSnapshot(bytes: Uint8Array): boolean {
  return bytes.length >= HEADER_BYTES && MAGIC.every((byte, i) => bytes[i] === byte);
}

/** The world a snapshot file holds. Rejects with `SnapshotError` for anything else. */
export async function decodeWorldSnapshot(bytes: Uint8Array): Promise<WorldState> {
  if (!looksLikeWorldSnapshot(bytes)) throw new SnapshotError('This is not a world snapshot.');
  const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
  const size = header.getUint32(4, true);
  if (size > MAX_SNAPSHOT_PACKED_BYTES) throw new SnapshotError('The snapshot is larger than any world.');
  let packed: Uint8Array;
  try {
    packed = await collect(through(bytes.subarray(HEADER_BYTES), new DecompressionStream('deflate-raw')), size);
  } catch (error) {
    if (error instanceof SnapshotError) throw error;
    throw new SnapshotError('The snapshot is damaged.');
  }
  if (packed.length !== size || checkOf(packed) !== header.getUint32(8, true)) throw new SnapshotError('The snapshot is damaged.');
  try {
    return decodeWorldFromJsb(getWasm().world_snapshot_to_jsb(packed));
  } catch {
    throw new SnapshotError('The snapshot does not hold a world this version reads.');
  }
}
