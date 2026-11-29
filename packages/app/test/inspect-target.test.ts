import { describe, expect, it } from 'vitest';
import { labelAtPoint, townAtClick, type LabelCandidate, type TownOnScreen } from '../src/lib/inspect-target';

// Owner, 2026-11-25 & 2026-11-29: clicking a town's name, country's name, quarter's name, or
// landmark's name must select that feature directly and switch the hover cursor to a pointer.

const atlas = {
  baseFontSize: 24,
  glyphs: Object.fromEntries(
    [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ '].map((c) => [c, { glyphAdvance: 12 }]),
  ),
} as never;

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

  it('at street zoom (>= 14.5) macro town labels are hidden so no phantom town box matches', () => {
    expect(townAtClick(400, 300, 14.5, [capital])).toBeNull();
  });
});

describe('clickable map labels (realms, cities, wards, landmarks)', () => {
  const realmCandidate: LabelCandidate = {
    x: 500,
    y: 250,
    feature: {
      kind: 'realm',
      id: 'realm-1',
      polityId: 1,
      name: 'Yaromnaland',
      lon: 0,
      lat: 0,
      bounds: { minLon: -1, maxLon: 1, minLat: -1, maxLat: 1 },
      settlementCount: 4,
      subtitle: 'Realm',
      description: 'Realm',
    },
  };

  const cityCandidate: LabelCandidate = {
    x: 500,
    y: 270,
    tier: 'capital',
    feature: {
      kind: 'city',
      id: 'city-1',
      settlementId: 1,
      polityId: 1,
      name: 'Yaromna',
      realmName: 'Yaromnaland',
      tierLabel: 'Capital',
      population: 40000,
      lon: 0,
      lat: 0,
      subtitle: 'Capital',
      description: 'Capital',
    },
  };

  const wardCandidate: LabelCandidate = {
    x: 600,
    y: 400,
    feature: {
      kind: 'ward',
      id: 'ward-1-w1',
      settlementId: 1,
      wardId: 'w1',
      cityName: 'Yaromna',
      name: 'Artisans Quarter',
      landUseLabel: 'Artisanal',
      lon: 0,
      lat: 0,
      subtitle: 'Ward',
      description: 'Ward',
    },
  };

  const landmarkCandidate: LabelCandidate = {
    x: 600,
    y: 400,
    feature: {
      kind: 'landmark',
      id: 'landmark-1-0',
      settlementId: 1,
      institutionId: 'inst-1',
      cityName: 'Yaromna',
      scaleLabel: 'Major',
      name: 'Sobor Cathedral',
      landmarkKind: 'temple',
      lon: 0,
      lat: 0,
      subtitle: 'Landmark',
      description: 'Landmark',
    },
  };

  it('hits country (realm) labels across their full scaled width when country labels are visible', () => {
    expect(labelAtPoint(565, 250, 7, [realmCandidate], { atlas })?.id).toBe('realm-1');
    expect(labelAtPoint(565, 250, 7, [realmCandidate], { atlas, countryLabelsVisible: false })).toBeNull();
  });

  it('prefers a city label over an overlapping country label underneath', () => {
    expect(labelAtPoint(500, 250, 6, [realmCandidate, cityCandidate], { atlas })?.id).toBe('city-1');
    // Far right end of Yaromnaland is outside Yaromna so it hits the realm
    expect(labelAtPoint(565, 250, 6, [realmCandidate, cityCandidate], { atlas })?.id).toBe('realm-1');
  });

  it('scales city hit boxes with settlementLabelZoomScale at mid zooms (z12)', () => {
    // At z12, icon is hidden (z >= 11) and capital name sits higher & wider at 1.48x scale
    expect(labelAtPoint(500, 238, 12, [cityCandidate], { atlas })?.id).toBe('city-1');
    // Below z11 icon disappears, so clicking far below baseline does not hit the invisible marker
    expect(labelAtPoint(500, 275, 12, [cityCandidate], { atlas })).toBeNull();
  });

  it('matches ward labels from z14 and prefers landmark labels from z15', () => {
    expect(labelAtPoint(600, 400, 13.5, [wardCandidate, landmarkCandidate], { atlas })).toBeNull();
    expect(labelAtPoint(600, 400, 14.5, [wardCandidate, landmarkCandidate], { atlas })?.id).toBe('ward-1-w1');
    expect(labelAtPoint(600, 400, 15.5, [wardCandidate, landmarkCandidate], { atlas })?.id).toBe('landmark-1-0');
    expect(
      labelAtPoint(600, 400, 15.5, [wardCandidate, landmarkCandidate], { atlas, cityLabelsVisible: false }),
    ).toBeNull();
  });
});
