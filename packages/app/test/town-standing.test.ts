import { describe, expect, it } from 'vitest';
import { TRADE_GOOD_SPECS } from '@fantasy-maps/core';
import { townCharacter, townSummary, townTrade, wealthBucket } from '../src/lib/town-standing';

// Owner, 2026-11-25: "income per head" told the reader nothing. A town's wealth is given as one of
// five buckets against the other towns of the same world, with what it sells and buys as the reason.

describe("a town's wealth bucket among the world's towns", () => {
  // Ten towns: two fall in each fifth.
  const world = [0.21, 0.24, 0.3, 0.33, 0.4, 0.42, 0.5, 0.55, 0.7, 0.8];

  it('the poorest fifth of towns are Poor and the richest fifth Rich', () => {
    expect(wealthBucket(0.21, world)).toBe('Poor');
    expect(wealthBucket(0.24, world)).toBe('Poor');
    expect(wealthBucket(0.7, world)).toBe('Rich');
    expect(wealthBucket(0.8, world)).toBe('Rich');
  });

  it('the fifths between are Modest, Comfortable and Prosperous', () => {
    expect(wealthBucket(0.3, world)).toBe('Modest');
    expect(wealthBucket(0.4, world)).toBe('Comfortable');
    expect(wealthBucket(0.55, world)).toBe('Prosperous');
  });

  it('the same income gives a different bucket in a richer world', () => {
    expect(wealthBucket(0.5, world)).toBe('Prosperous');
    expect(wealthBucket(0.5, [0.5, 0.6, 0.7, 0.8, 0.9])).toBe('Poor');
  });

  it('towns with the same income share a bucket', () => {
    expect(wealthBucket(0.4, [0.4, 0.4, 0.4, 0.4, 0.9])).toBe(wealthBucket(0.4, [0.4, 0.4, 0.4, 0.4, 0.9]));
    expect(wealthBucket(0.4, [0.4, 0.4, 0.4, 0.4, 0.9])).toBe('Poor');
  });
});

describe('what a town sells and buys', () => {
  it('it sells what it makes more of than it uses, largest first, and buys what it is short of', () => {
    const trade = townTrade({ grain: -400, timber: 900, ore: 120, cloth: -30, salt: 0 });
    expect(trade.sells).toEqual(['timber', 'ore']);
    expect(trade.buys).toEqual(['grain', 'cloth']);
  });

  it('only the three largest of each are named', () => {
    const trade = townTrade({ a: 5, b: 50, c: 500, d: 5000, e: -1, f: -2, g: -3, h: -4 });
    expect(trade.sells).toEqual(['d', 'c', 'b']);
    expect(trade.buys).toEqual(['h', 'g', 'f']);
  });

  it('a town in balance sells and buys nothing', () => {
    expect(townTrade({ grain: 0.4, timber: -0.2 })).toEqual({ sells: [], buys: [] });
  });

  it('treats raw-silk and silk-textiles as a distinct high-value luxury supply chain separate from textiles', () => {
    expect(TRADE_GOOD_SPECS['raw-silk']).toEqual({
      id: 'raw-silk',
      category: 'raw',
      inputs: [],
      primarySector: 'textiles',
      valueToWeight: 'high',
    });
    expect(TRADE_GOOD_SPECS['silk-textiles']).toEqual({
      id: 'silk-textiles',
      category: 'manufactured',
      inputs: ['raw-silk'],
      primarySector: 'textiles',
      valueToWeight: 'high',
    });
    expect(TRADE_GOOD_SPECS.textiles.id).toBe('textiles');
    // Small luxury tonnage (0.25 t) trades meaningfully for silk textiles while bulk grain at 0.4 t does not
    const trade = townTrade({ 'silk-textiles': 0.25, grain: 0.4, textiles: -0.3 });
    expect(trade.sells).toEqual(['silk-textiles']);
    expect(trade.buys).toEqual(['textiles']);
  });
});

// Owner, 2026-11-25: a town should be described by how it earns its living, such as "trade
// crossroads" or "mining town".
describe('what kind of place a town is', () => {
  it('a town where one line of work clearly leads is named for it', () => {
    expect(townCharacter({ mining: 0.5, 'crop-farming': 0.2, forestry: 0.1 }, 'town')).toBe('Mining town');
    expect(townCharacter({ 'overland-trade': 0.36, 'crop-farming': 0.12 }, 'metropolis')).toBe('Crossroads metropolis');
    expect(townCharacter({ 'maritime-trade': 0.4, fishing: 0.2 }, 'metropolis')).toBe('Port metropolis');
  });

  it("it is a village, town, city or metropolis by the generator's size band", () => {
    expect(townCharacter({ forestry: 0.6, livestock: 0.1 }, 'village')).toBe('Logging village');
    expect(townCharacter({ forestry: 0.6, livestock: 0.1 }, 'town')).toBe('Logging town');
    expect(townCharacter({ forestry: 0.6, livestock: 0.1 }, 'city')).toBe('Logging city');
    expect(townCharacter({ forestry: 0.6, livestock: 0.1 }, 'metropolis')).toBe('Logging metropolis');
  });

  it('where two lines of work lead together, both are named, the larger first', () => {
    expect(townCharacter({ forestry: 0.3, 'crop-farming': 0.28, mining: 0.05 }, 'town')).toBe('Logging and farming town');
    expect(townCharacter({ 'overland-trade': 0.2, 'maritime-trade': 0.18 }, 'city')).toBe('Trading city by road and sea');
  });

  it('a town with no recorded economy has no descriptor', () => {
    expect(townCharacter({}, 'town')).toBeNull();
  });
});

// Owner, 2026-11-25: wealth and kind of place read as one line, such as "Comfortable logging and farming town".
describe("a town's wealth and kind of place in one line", () => {
  it('the bucket comes first, then the kind of place', () => {
    expect(townSummary('Comfortable', 'Logging and farming town')).toBe('Comfortable logging and farming town');
    expect(townSummary('Rich', 'Crossroads town')).toBe('Rich crossroads town');
  });

  it('a town with no recorded economy is described by its bucket alone', () => {
    expect(townSummary('Poor', null)).toBe('Poor');
  });
});
