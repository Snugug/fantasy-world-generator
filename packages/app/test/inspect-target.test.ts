import { describe, expect, it } from 'vitest';
import { townAtClick, type TownOnScreen } from '../src/lib/inspect-target';

// Owner, 2026-11-25: clicking a town's name must select the town; the marker alone is a target a
// few pixels wide on a zoomed-out map. The name is drawn centred above the marker
// (tiles/src/symbol-buffer.ts): a capital's is 15.5 px tall and starts 10 px above the marker's centre.

const capital: TownOnScreen = { id: 1, name: 'Ketald', tier: 'capital', x: 400, y: 300 };
const village: TownOnScreen = { id: 2, name: 'Monks', tier: 'none', x: 430, y: 300 };

describe('which town a click on the map means', () => {
  it('a click on the marker selects the town', () => {
    expect(townAtClick(400, 300, 6, [capital])?.id).toBe(1);
  });

  it('a click on the name above the marker selects the town', () => {
    // The middle of the name: 18 px above the marker. Its last letter: about 20 px to the right.
    expect(townAtClick(400, 282, 6, [capital])?.id).toBe(1);
    expect(townAtClick(420, 282, 6, [capital])?.id).toBe(1);
  });

  it('a click well away from the marker and the name selects no town', () => {
    expect(townAtClick(400, 340, 6, [capital])).toBeNull();
    expect(townAtClick(470, 282, 6, [capital])).toBeNull();
    expect(townAtClick(400, 250, 6, [capital])).toBeNull();
  });

  it('between two towns whose names overlap, the nearer marker wins', () => {
    expect(townAtClick(420, 296, 6, [capital, village])?.id).toBe(2);
    expect(townAtClick(408, 296, 6, [capital, village])?.id).toBe(1);
  });

  it('below zoom 4 only capitals are drawn, so only capitals can be clicked', () => {
    expect(townAtClick(430, 300, 3, [village])).toBeNull();
    expect(townAtClick(400, 300, 3, [capital])?.id).toBe(1);
  });
});
