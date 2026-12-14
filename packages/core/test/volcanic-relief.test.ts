import { describe, expect, it } from 'vitest';
import {
  buildVolcanoReliefFieldFromParts,
  computeWorldBounds,
  evaluateVolcanicReliefAtCanonical,
  evaluateVolcanicReliefAtLonLat,
  getDefaultMapWidthKmForTemplate,
  getFormatLandscapeRatio,
  sampleVolcanoSpecCanonical,
  type LandmassTemplate,
  type Volcano,
  type VolcanoKind,
  type VolcanoTectonicSetting,
} from '../src/index.js';

function makeVolcano(
  id: number,
  kind: VolcanoKind,
  lon = 0,
  lat = 41,
  tectonicSetting?: VolcanoTectonicSetting,
): Volcano {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    activity: 'active',
    tectonicSetting:
      tectonicSetting ??
      (kind === 'shield' ? 'hotspot' : kind === 'rift-fissure' ? 'rift' : 'subduction-arc'),
    cellId: 0,
    lon,
    lat,
    elevationMeters: 1200,
    plateId: 1,
  };
}

describe('analytical volcanic relief profiles', () => {
  const bounds = computeWorldBounds({ aspect: '16:9', mapWidthKm: 6400, climateBand: 'temperate' });
  const centerLon = (bounds.minLon + bounds.maxLon) * 0.5;
  const centerLat = (bounds.minLat + bounds.maxLat) * 0.5;

  it.each<VolcanoKind>(['stratovolcano', 'caldera', 'shield', 'rift-fissure'])(
    '%s stays non-negative everywhere and vanishes cleanly at outerRadius',
    (kind) => {
      const field = buildVolcanoReliefFieldFromParts(
        [makeVolcano(7, kind, centerLon, centerLat)],
        2026,
        'continents',
        '16:9',
        0,
        bounds,
      );
      const spec = field.specs[0]!;
      let peak = 0;
      for (let i = 0; i <= 40; i++) {
        const r = (spec.outerRadius * 1.15 * i) / 40;
        for (let a = 0; a < 16; a++) {
          const ang = (a / 16) * Math.PI * 2;
          const h = sampleVolcanoSpecCanonical(spec, spec.cx + Math.cos(ang) * r, spec.cy + Math.sin(ang) * r);
          expect(h).toBeGreaterThanOrEqual(0);
          if (h > peak) peak = h;
          if (r >= spec.outerRadius) {
            expect(h).toBe(0);
          }
        }
      }
      expect(peak).toBeGreaterThan(380);
    },
  );

  it('produces Earth-realistic physical kilometer diameters across templates (no sheet-width inflation)', () => {
    const ratio = getFormatLandscapeRatio('16:9');
    for (const template of ['pangea', 'continents', 'shattered'] as const satisfies readonly LandmassTemplate[]) {
      const wKm = getDefaultMapWidthKmForTemplate(template);
      const hKm = wKm / ratio;
      const b = computeWorldBounds({ aspect: '16:9', mapWidthKm: wKm, climateBand: 'temperate' });
      const lon = (b.minLon + b.maxLon) * 0.5;
      const lat = (b.minLat + b.maxLat) * 0.5;

      const strato = buildVolcanoReliefFieldFromParts(
        [makeVolcano(1, 'stratovolcano', lon, lat, 'subduction-arc')],
        2026,
        template,
        '16:9',
        0,
        b,
      ).specs[0]!;
      expect(strato.baseRadius * 2 * hKm, `${template} strato base km`).toBeGreaterThanOrEqual(14);
      expect(strato.baseRadius * 2 * hKm, `${template} strato base km`).toBeLessThanOrEqual(32);
      expect(strato.innerRadius * 2 * hKm, `${template} strato crater km`).toBeGreaterThanOrEqual(1.2);
      expect(strato.innerRadius * 2 * hKm, `${template} strato crater km`).toBeLessThanOrEqual(3.1);

      const arcCaldera = buildVolcanoReliefFieldFromParts(
        [makeVolcano(2, 'caldera', lon, lat, 'subduction-arc')],
        2026,
        template,
        '16:9',
        0,
        b,
      ).specs[0]!;
      expect(arcCaldera.innerRadius * 2 * hKm, `${template} arc caldera km`).toBeGreaterThanOrEqual(5);
      expect(arcCaldera.innerRadius * 2 * hKm, `${template} arc caldera km`).toBeLessThanOrEqual(11);

      const hotspotCaldera = buildVolcanoReliefFieldFromParts(
        [makeVolcano(3, 'caldera', lon, lat, 'hotspot')],
        2026,
        template,
        '16:9',
        0,
        b,
      ).specs[0]!;
      expect(hotspotCaldera.innerRadius * 2 * hKm, `${template} hotspot caldera km`).toBeGreaterThanOrEqual(16);
      expect(hotspotCaldera.innerRadius * 2 * hKm, `${template} hotspot caldera km`).toBeLessThanOrEqual(32);

      const shield = buildVolcanoReliefFieldFromParts(
        [makeVolcano(4, 'shield', lon, lat, 'hotspot')],
        2026,
        template,
        '16:9',
        0,
        b,
      ).specs[0]!;
      expect(shield.baseRadius * 2 * hKm, `${template} shield base km`).toBeGreaterThanOrEqual(34);
      expect(shield.baseRadius * 2 * hKm, `${template} shield base km`).toBeLessThanOrEqual(76);
      expect(shield.innerRadius * 2 * hKm, `${template} shield pit km`).toBeGreaterThanOrEqual(2.6);
      expect(shield.innerRadius * 2 * hKm, `${template} shield pit km`).toBeLessThanOrEqual(5.8);

      const rift = buildVolcanoReliefFieldFromParts(
        [makeVolcano(5, 'rift-fissure', lon, lat, 'rift')],
        2026,
        template,
        '16:9',
        0,
        b,
      ).specs[0]!;
      expect(rift.baseRadius * 2 * hKm, `${template} rift length km`).toBeGreaterThanOrEqual(22);
      expect(rift.baseRadius * 2 * hKm, `${template} rift length km`).toBeLessThanOrEqual(46);
      expect(rift.innerRadius * 2 * hKm, `${template} rift trench km`).toBeGreaterThanOrEqual(0.9);
      expect(rift.innerRadius * 2 * hKm, `${template} rift trench km`).toBeLessThanOrEqual(2.2);
    }
  });

  it('stratovolcano forms a steep rim higher than both outer flanks and sunken summit crater, with flank barrancos', () => {
    const field = buildVolcanoReliefFieldFromParts(
      [makeVolcano(3, 'stratovolcano', centerLon, centerLat)],
      2026,
      'continents',
      '16:9',
      0,
      bounds,
    );
    const spec = field.specs[0]!;
    const centerH = sampleVolcanoSpecCanonical(spec, spec.cx, spec.cy);
    let maxRim = 0;
    let minMidFlank = Infinity;
    let maxMidFlank = -Infinity;
    for (let a = 0; a < 48; a++) {
      const ang = (a / 48) * Math.PI * 2;
      const rx = Math.cos(ang) * spec.innerRadius * 1.02;
      const ry = Math.sin(ang) * spec.innerRadius * 1.02 * spec.aspect;
      const cx = spec.cx + rx * spec.cosRot - ry * spec.sinRot;
      const cy = spec.cy + rx * spec.sinRot + ry * spec.cosRot;
      const rh = sampleVolcanoSpecCanonical(spec, cx, cy);
      if (rh > maxRim) maxRim = rh;

      const fx = Math.cos(ang) * spec.baseRadius * 0.45;
      const fy = Math.sin(ang) * spec.baseRadius * 0.45 * spec.aspect;
      const fcx = spec.cx + fx * spec.cosRot - fy * spec.sinRot;
      const fcy = spec.cy + fx * spec.sinRot + fy * spec.cosRot;
      const fh = sampleVolcanoSpecCanonical(spec, fcx, fcy);
      if (fh < minMidFlank) minMidFlank = fh;
      if (fh > maxMidFlank) maxMidFlank = fh;
    }
    expect(maxRim).toBeGreaterThan(750);
    expect(maxRim - centerH).toBeGreaterThan(180);
    expect(maxMidFlank - minMidFlank).toBeGreaterThan(60);
  });

  it('caldera forms a high scalloped rim surrounding a deeply collapsed interior basin', () => {
    const field = buildVolcanoReliefFieldFromParts(
      [makeVolcano(5, 'caldera', centerLon, centerLat)],
      2026,
      'continents',
      '16:9',
      0,
      bounds,
    );
    const spec = field.specs[0]!;
    let maxRim = 0;
    let minFloor = Infinity;
    for (let a = 0; a < 36; a++) {
      const ang = (a / 36) * Math.PI * 2;
      const rx = Math.cos(ang) * spec.innerRadius * 1.02;
      const ry = Math.sin(ang) * spec.innerRadius * 1.02 * spec.aspect;
      const cx = spec.cx + rx * spec.cosRot - ry * spec.sinRot;
      const cy = spec.cy + rx * spec.sinRot + ry * spec.cosRot;
      maxRim = Math.max(maxRim, sampleVolcanoSpecCanonical(spec, cx, cy));

      const ix = Math.cos(ang) * spec.innerRadius * 0.58;
      const iy = Math.sin(ang) * spec.innerRadius * 0.58 * spec.aspect;
      const icx = spec.cx + ix * spec.cosRot - iy * spec.sinRot;
      const icy = spec.cy + ix * spec.sinRot + iy * spec.cosRot;
      minFloor = Math.min(minFloor, sampleVolcanoSpecCanonical(spec, icx, icy));
    }
    expect(maxRim).toBeGreaterThan(600);
    expect(maxRim - minFloor).toBeGreaterThan(420);
  });

  it('shield volcano forms a broad dome with a collapsed summit pit caldera', () => {
    const field = buildVolcanoReliefFieldFromParts(
      [makeVolcano(9, 'shield', centerLon, centerLat)],
      2026,
      'continents',
      '16:9',
      0,
      bounds,
    );
    const spec = field.specs[0]!;
    const centerH = sampleVolcanoSpecCanonical(spec, spec.cx, spec.cy);
    const rimX = spec.cx + spec.innerRadius * 1.06 * spec.cosRot;
    const rimY = spec.cy + spec.innerRadius * 1.06 * spec.sinRot;
    const rimH = sampleVolcanoSpecCanonical(spec, rimX, rimY);
    const outerX = spec.cx + spec.baseRadius * 0.65 * spec.cosRot;
    const outerY = spec.cy + spec.baseRadius * 0.65 * spec.sinRot;
    const outerH = sampleVolcanoSpecCanonical(spec, outerX, outerY);
    expect(rimH).toBeGreaterThan(600);
    expect(rimH - centerH).toBeGreaterThan(160);
    expect(outerH).toBeGreaterThan(140);
  });

  it('rift-fissure forms paired raised ramparts flanking a sunken central graben trench', () => {
    const field = buildVolcanoReliefFieldFromParts(
      [makeVolcano(11, 'rift-fissure', centerLon, centerLat)],
      2026,
      'continents',
      '16:9',
      0,
      bounds,
    );
    const spec = field.specs[0]!;
    const trenchH = sampleVolcanoSpecCanonical(spec, spec.cx, spec.cy);
    const offY = spec.innerRadius * 1.08;
    const rim1H = sampleVolcanoSpecCanonical(
      spec,
      spec.cx - offY * spec.sinRot,
      spec.cy + offY * spec.cosRot,
    );
    const rim2H = sampleVolcanoSpecCanonical(
      spec,
      spec.cx + offY * spec.sinRot,
      spec.cy - offY * spec.cosRot,
    );
    expect(Math.min(rim1H, rim2H)).toBeGreaterThan(360);
    expect(Math.min(rim1H, rim2H) - trenchH).toBeGreaterThan(120);
  });

  it('evaluateVolcanicReliefAtLonLat agrees with canonical evaluation', () => {
    const field = buildVolcanoReliefFieldFromParts(
      [makeVolcano(1, 'caldera', centerLon, centerLat)],
      2026,
      'continents',
      '16:9',
      0,
      bounds,
    );
    const spec = field.specs[0]!;
    const byLonLat = evaluateVolcanicReliefAtLonLat(field, centerLon, centerLat);
    const byCanon = evaluateVolcanicReliefAtCanonical(field, spec.cx, spec.cy);
    expect(byLonLat).toBeCloseTo(byCanon, 4);
  });
});
