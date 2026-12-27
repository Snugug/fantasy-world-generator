/**
 * Claims about world snapshots (issue #23): a snapshot reopens as the same world, is a small
 * fraction of the world's size, and a damaged one is refused.
 *
 * Worlds: the shared 2,000-cell world and the shared default-size world, both from the store.
 */
import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { decodeWorldSnapshot, encodeWorldSnapshot, generateWorld, getWorldJsbBytes, SnapshotError } from '../src/index.js';
import { GOLDEN_WORLDS } from './helpers/golden-worlds.js';
import { cachedWorld } from './helpers/world-cache.js';

const small = (): WorldState => cachedWorld('world-edits-4401', () => generateWorld({ worldSeed: 4401, targetCellCount: 2000 }));
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0;

describe('a world snapshot', () => {
  it('reopens as the same world, from under a third of its bytes', async () => {
    const world = small();
    const snapshot = await encodeWorldSnapshot(world);
    const reopened = await decodeWorldSnapshot(snapshot);
    const bytes = getWorldJsbBytes(world);
    expect(sameBytes(getWorldJsbBytes(reopened), bytes)).toBe(true);
    expect(snapshot.length * 3).toBeLessThan(bytes.length);
  });

  it('of a default-size world is under 2.5 MB', async () => {
    const world = cachedWorld('continents-2026', GOLDEN_WORLDS['continents-2026']!);
    const snapshot = await encodeWorldSnapshot(world);
    expect(snapshot.length).toBeLessThan(2_500_000);
    expect(sameBytes(getWorldJsbBytes(await decodeWorldSnapshot(snapshot)), getWorldJsbBytes(world))).toBe(true);
  });

  it('is refused when it is damaged', async () => {
    const good = await encodeWorldSnapshot(small());
    const changed = (at: number, byte: number): Uint8Array => {
      const copy = good.slice();
      copy[at] = byte;
      return copy;
    };
    const damaged: [string, Uint8Array][] = [
      ['no bytes', new Uint8Array(0)],
      ['another kind of file', new TextEncoder().encode('{"formatVersion":2}')],
      ['a snapshot cut short', good.subarray(0, good.length - 40)],
      ['a snapshot cut to its header', good.subarray(0, 8)],
      ['a stated size that is too small', changed(4, good[4]! ^ 1)],
      ['a stated size larger than any world', changed(7, 0xff)],
      ['a changed byte in the middle', changed(good.length >> 1, good[good.length >> 1]! ^ 0x55)],
    ];
    for (const [name, bytes] of damaged) {
      await expect(decodeWorldSnapshot(bytes), name).rejects.toBeInstanceOf(SnapshotError);
    }
  });
});
