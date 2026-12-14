import { mercatorNormalizedToLonLat } from '../geo.js';
import type { Volcano } from '../tectonics.js';
import type { VolcanoReliefSpec } from './volcanic-relief-profiles.js';

/** Pure stateless hash returning [0, 1) deterministically across TS and Rust. */
export function hashVolcano01(seed: number, id: number, salt: number): number {
  let h =
    (Math.imul(seed | 0, 0x9e3779b1) ^
      Math.imul(id | 0, 0x85ebca77) ^
      Math.imul(salt | 0, 0xc2b2ae3d)) |
    0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function hRange(seed: number, id: number, salt: number, lo: number, hi: number): number {
  return lo + (hi - lo) * hashVolcano01(seed, id, salt);
}

export function rotateVolcanoUvCw(u: number, v: number, rot: 0 | 1 | 2 | 3): [number, number] {
  switch (rot) {
    case 0:
      return [u, v];
    case 1:
      return [v, 1 - u];
    case 2:
      return [1 - u, 1 - v];
    case 3:
      return [1 - v, u];
  }
}

export function unrotateVolcanoUvCw(su: number, sv: number, rot: 0 | 1 | 2 | 3): [number, number] {
  switch (rot) {
    case 0:
      return [su, sv];
    case 1:
      return [1 - sv, su];
    case 2:
      return [1 - su, 1 - sv];
    case 3:
      return [sv, 1 - su];
  }
}

function canonicalBoxToLonLatBounds(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  aspectRatio: number,
  rot: 0 | 1 | 2 | 3,
  nxMin: number,
  nySouth: number,
  spanNx: number,
  spanNy: number,
): [number, number, number, number] {
  const invR = 1 / aspectRatio;
  const corners: ReadonlyArray<[number, number]> = [
    [minX * invR, minY],
    [maxX * invR, minY],
    [minX * invR, maxY],
    [maxX * invR, maxY],
  ];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < 4; i++) {
    const [cu, cv] = corners[i]!;
    const [su, sv] = rotateVolcanoUvCw(cu, cv, rot);
    const nx = nxMin + su * spanNx;
    const ny = nySouth + sv * spanNy;
    const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, maxLon, minLat, maxLat];
}

/** Builds deterministic geomorphological relief parameters for a single volcano in physical km converted to canonical sheet units. */
export function buildVolcanoReliefSpec(
  v: Volcano,
  cx: number,
  cy: number,
  seed: number,
  aspectRatio: number,
  templateHeightKm: number,
  rot: 0 | 1 | 2 | 3,
  nxMin: number,
  nySouth: number,
  spanNx: number,
  spanNy: number,
): VolcanoReliefSpec {
  const id = v.id;
  const active = v.activity === 'active';
  const kmToCanon = 1 / Math.max(200, templateHeightKm);
  const angle = hRange(seed, id, 1, 0, Math.PI * 2);
  const cosRot = Math.cos(angle);
  const sinRot = Math.sin(angle);
  const wobblePhase2 = hRange(seed, id, 2, 0, Math.PI * 2);
  const wobblePhase3 = hRange(seed, id, 3, 0, Math.PI * 2);
  const wobblePhase5 = hRange(seed, id, 4, 0, Math.PI * 2);

  let baseRadius: number;
  let innerRadius: number;
  let rimHeightMeters: number;
  let depressionDepthMeters: number;
  let aspect: number;
  let outerRadius: number;
  let barrancoCount = 9;
  const barrancoPhase = hRange(seed, id, 5, 0, Math.PI * 2);
  let barrancoAmp = 0.07;
  let hasBreach = false;
  const breachAngle = hRange(seed, id, 6, -Math.PI, Math.PI);
  let breachDepthFrac = 0.42;
  let domeEnabled = false;
  let domeOffX = 0;
  let domeOffY = 0;
  let domeRadius = 0;
  let domeHeightMeters = 0;
  let paraCount = 0;
  let para1X = 0;
  let para1Y = 0;
  let para1R = 0;
  let para1H = 0;
  let para2X = 0;
  let para2Y = 0;
  let para2R = 0;
  let para2H = 0;
  let armCount = 0;
  let armAngle1 = 0;
  let armAngle2 = 0;
  let curveAmp = 0;
  let ventCount = 0;

  if (v.kind === 'stratovolcano') {
    // Grosse et al. (2014): basal diameter 14..32 km, summit crater diameter 1.2..3.0 km (median ~2.2 km), depth 220..480 m
    baseRadius = hRange(seed, id, 10, 7.0, 16.0) * kmToCanon;
    innerRadius = Math.min(baseRadius * 0.19, hRange(seed, id, 11, 0.6, 1.5) * kmToCanon);
    rimHeightMeters = hRange(seed, id, 12, 800, 1320);
    depressionDepthMeters = rimHeightMeters * hRange(seed, id, 13, 0.28, 0.4);
    aspect = hRange(seed, id, 14, 0.86, 1.0);
    outerRadius = baseRadius * 1.18;
    barrancoCount = Math.floor(hRange(seed, id, 15, 7, 13));
    barrancoAmp = hRange(seed, id, 16, 0.065, 0.105);
    hasBreach = hashVolcano01(seed, id, 17) < 0.5;
    breachDepthFrac = hRange(seed, id, 18, 0.36, 0.54);
    domeEnabled = active || hashVolcano01(seed, id, 19) < 0.35;
    domeHeightMeters = depressionDepthMeters * hRange(seed, id, 20, 0.18, 0.32);

    const pRoll = hashVolcano01(seed, id, 21);
    paraCount = pRoll < 0.3 ? 0 : pRoll < 0.72 ? 1 : 2;
    if (paraCount >= 1) {
      const a1 = hRange(seed, id, 22, 0, Math.PI * 2);
      const d1 = baseRadius * hRange(seed, id, 23, 0.45, 0.66);
      para1X = Math.cos(a1) * d1;
      para1Y = Math.sin(a1) * d1;
      para1R = baseRadius * hRange(seed, id, 24, 0.16, 0.23);
      para1H = rimHeightMeters * hRange(seed, id, 25, 0.15, 0.23);
    }
    if (paraCount >= 2) {
      const a2 = hRange(seed, id, 22, 0, Math.PI * 2) + hRange(seed, id, 26, 1.7, 4.4);
      const d2 = baseRadius * hRange(seed, id, 27, 0.46, 0.68);
      para2X = Math.cos(a2) * d2;
      para2Y = Math.sin(a2) * d2;
      para2R = baseRadius * hRange(seed, id, 28, 0.14, 0.2);
      para2H = rimHeightMeters * hRange(seed, id, 29, 0.12, 0.19);
    }
  } else if (v.kind === 'caldera') {
    // Wood (1984) & GVP/CCDB: arc calderas 5..11 km diameter (~40% of 16..30 km edifice);
    // continental hotspot/rift resurgent calderas 16..32 km diameter (Valles / Long Valley / Taupo).
    const isSupervolcanoSetting = v.tectonicSetting === 'hotspot' || v.tectonicSetting === 'rift';
    const calRadiusKm = isSupervolcanoSetting
      ? hRange(seed, id, 11, 8.0, 16.0)
      : hRange(seed, id, 11, 2.5, 5.5);
    innerRadius = calRadiusKm * kmToCanon;
    baseRadius = calRadiusKm * hRange(seed, id, 10, 2.25, 2.85) * kmToCanon;
    rimHeightMeters = isSupervolcanoSetting
      ? hRange(seed, id, 12, 580, 940)
      : hRange(seed, id, 12, 620, 1000);
    depressionDepthMeters = rimHeightMeters * hRange(seed, id, 13, 0.72, 0.84);
    aspect = hRange(seed, id, 14, 0.76, 0.96);
    outerRadius = baseRadius * 1.22;
    barrancoCount = Math.floor(hRange(seed, id, 15, 6, 11));
    barrancoAmp = hRange(seed, id, 16, 0.045, 0.075);
    domeEnabled = hashVolcano01(seed, id, 17) < 0.85;
    if (domeEnabled) {
      const isOffCenter = hashVolcano01(seed, id, 18) < 0.55;
      const dAng = hRange(seed, id, 19, 0, Math.PI * 2);
      const dDist = isOffCenter ? innerRadius * hRange(seed, id, 20, 0.18, 0.3) : 0;
      domeOffX = Math.cos(dAng) * dDist;
      domeOffY = Math.sin(dAng) * dDist * aspect;
      domeRadius = innerRadius * hRange(seed, id, 21, isOffCenter ? 0.26 : 0.36, isOffCenter ? 0.36 : 0.48);
      domeHeightMeters = depressionDepthMeters * hRange(seed, id, 22, 0.36, 0.56);
    }
  } else if (v.kind === 'shield') {
    // Mauna Loa / Fernandina / Erta Ale / Piton de la Fournaise: 34..76 km base, 2.6..5.8 km summit caldera
    baseRadius = hRange(seed, id, 10, 17.0, 38.0) * kmToCanon;
    innerRadius = Math.min(baseRadius * 0.18, hRange(seed, id, 11, 1.3, 2.9) * kmToCanon);
    rimHeightMeters = hRange(seed, id, 12, 620, 1040);
    depressionDepthMeters = rimHeightMeters * hRange(seed, id, 13, 0.32, 0.46);
    aspect = hRange(seed, id, 14, 0.58, 0.76);
    outerRadius = baseRadius * 1.08;
    const pAng = hRange(seed, id, 15, 0, Math.PI * 2);
    domeOffX = Math.cos(pAng) * innerRadius * 0.22;
    domeOffY = Math.sin(pAng) * innerRadius * 0.22 * aspect;
    domeRadius = innerRadius * hRange(seed, id, 16, 0.25, 0.34);
    domeHeightMeters = hRange(seed, id, 17, 100, 190);
    armCount = hashVolcano01(seed, id, 18) < 0.55 ? 2 : 3;
    if (armCount === 2) {
      armAngle1 = hRange(seed, id, 19, 2.4, 3.0);
    } else {
      armAngle1 = hRange(seed, id, 19, 1.95, 2.3);
      armAngle2 = hRange(seed, id, 20, 4.05, 4.4);
    }
    paraCount = 2;
    const d1 = baseRadius * hRange(seed, id, 21, 0.36, 0.58);
    para1X = d1;
    para1Y = 0;
    para1R = Math.min(baseRadius * 0.08, 1.4 * kmToCanon);
    para1H = hRange(seed, id, 22, 120, 210);
    const d2 = baseRadius * hRange(seed, id, 23, 0.38, 0.62);
    para2X = Math.cos(armAngle1) * d2;
    para2Y = Math.sin(armAngle1) * d2;
    para2R = Math.min(baseRadius * 0.075, 1.3 * kmToCanon);
    para2H = hRange(seed, id, 24, 110, 190);
  } else {
    // Krafla / Eldgja / Laki: 22..46 km fissure length, 7..14 km apron width, 0.9..2.2 km graben trench
    const halfLenKm = hRange(seed, id, 10, 11.0, 23.0);
    const halfApronKm = hRange(seed, id, 11, 3.5, 7.0);
    baseRadius = halfLenKm * kmToCanon;
    aspect = halfApronKm / halfLenKm;
    innerRadius = hRange(seed, id, 12, 0.45, 1.1) * kmToCanon;
    rimHeightMeters = hRange(seed, id, 13, 380, 650);
    depressionDepthMeters = rimHeightMeters * hRange(seed, id, 14, 0.44, 0.58);
    curveAmp = hRange(seed, id, 15, -1.6, 1.6) * kmToCanon;
    ventCount = Math.floor(hRange(seed, id, 16, 3, 6));
    outerRadius = Math.hypot(baseRadius, baseRadius * aspect + Math.abs(curveAmp)) * 1.04;
  }

  const [minLon, maxLon, minLat, maxLat] = canonicalBoxToLonLatBounds(
    cx - outerRadius,
    cx + outerRadius,
    cy - outerRadius,
    cy + outerRadius,
    aspectRatio,
    rot,
    nxMin,
    nySouth,
    spanNx,
    spanNy,
  );

  return {
    id,
    kind: v.kind,
    active,
    cx,
    cy,
    outerRadius,
    minLon,
    maxLon,
    minLat,
    maxLat,
    baseRadius,
    innerRadius,
    rimHeightMeters,
    depressionDepthMeters,
    aspect,
    cosRot,
    sinRot,
    wobblePhase2,
    wobblePhase3,
    wobblePhase5,
    barrancoCount,
    barrancoPhase,
    barrancoAmp,
    hasBreach,
    breachAngle,
    breachDepthFrac,
    domeEnabled,
    domeOffX,
    domeOffY,
    domeRadius,
    domeHeightMeters,
    paraCount,
    para1X,
    para1Y,
    para1R,
    para1H,
    para2X,
    para2Y,
    para2R,
    para2H,
    armCount,
    armAngle1,
    armAngle2,
    curveAmp,
    ventCount,
  };
}
