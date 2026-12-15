import type { VolcanoKind } from '../tectonics.js';

/** Deterministic precomputed landform parameters for a single volcano in canonical sheet space. */
export interface VolcanoReliefSpec {
  readonly id: number;
  readonly kind: VolcanoKind;
  readonly active: boolean;
  /** Center in canonical isotropic sheet coordinates: cx = cu * aspect, cy = cv. */
  readonly cx: number;
  readonly cy: number;
  /** Guaranteed zero-value bounding radius in canonical isotropic sheet units. */
  readonly outerRadius: number;
  /** Tight geographic bounding box for fast per-tile and per-point culling. */
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
  readonly baseRadius: number;
  readonly innerRadius: number;
  readonly rimHeightMeters: number;
  readonly depressionDepthMeters: number;
  readonly aspect: number;
  readonly cosRot: number;
  readonly sinRot: number;
  readonly wobblePhase2: number;
  readonly wobblePhase3: number;
  readonly wobblePhase5: number;
  readonly barrancoCount: number;
  readonly barrancoPhase: number;
  readonly barrancoAmp: number;
  readonly hasBreach: boolean;
  readonly breachAngle: number;
  readonly breachDepthFrac: number;
  readonly domeEnabled: boolean;
  readonly domeOffX: number;
  readonly domeOffY: number;
  readonly domeRadius: number;
  readonly domeHeightMeters: number;
  readonly paraCount: number;
  readonly para1X: number;
  readonly para1Y: number;
  readonly para1R: number;
  readonly para1H: number;
  readonly para2X: number;
  readonly para2Y: number;
  readonly para2R: number;
  readonly para2H: number;
  readonly armCount: number;
  readonly armAngle1: number;
  readonly armAngle2: number;
  readonly curveAmp: number;
  readonly ventCount: number;
}

function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function wrapAngleDiff(a: number, b: number): number {
  let d = a - b;
  const twoPi = Math.PI * 2;
  while (d > Math.PI) d -= twoPi;
  while (d < -Math.PI) d += twoPi;
  return d;
}

function cinderConeWithCrater(dx: number, dy: number, radius: number, height: number): number {
  const r = Math.hypot(dx, dy);
  if (r >= radius) return 0;
  const craterR = radius * 0.24;
  if (r > craterR) {
    const u = (r - craterR) / (radius - craterR);
    return height * Math.pow(1 - u, 1.65);
  }
  const t = r / craterR;
  const bowl = smoothstep(0.25, 0.96, t);
  return height * (1 - 0.38 * (1 - bowl));
}

function evalStratovolcano(s: VolcanoReliefSpec, rx: number, ry: number): number {
  const ex = rx;
  const ey = ry / s.aspect;
  const rawR = Math.hypot(ex, ey);
  const theta = rawR > 1e-12 ? Math.atan2(ey, ex) : 0;
  const wobble =
    1 +
    0.075 * Math.cos(2 * theta + s.wobblePhase2) +
    0.045 * Math.cos(3 * theta + s.wobblePhase3);
  const rEff = rawR / wobble;
  const rCrater = s.innerRadius;
  const rBase = s.baseRadius;

  let h = 0;
  if (rEff < rBase) {
    const rimMod = 1 + 0.06 * Math.cos(2 * theta + s.wobblePhase3) + 0.04 * Math.cos(3 * theta + s.wobblePhase5);
    const rimH = s.rimHeightMeters * rimMod;
    if (rEff > rCrater) {
      const u = (rEff - rCrater) / (rBase - rCrater);
      const cone = rimH * Math.pow(1 - u, 1.62);
      const gullyEnv = Math.sin(Math.PI * u) * (1 - u);
      const gully =
        s.barrancoAmp *
        rimH *
        gullyEnv *
        (0.68 * Math.sin(s.barrancoCount * theta + s.barrancoPhase + 0.55 * u) +
          0.32 * Math.cos((s.barrancoCount * 2 - 1) * theta - s.barrancoPhase * 0.7 + 0.9 * u));
      h = Math.max(0, cone + gully);
      if (s.hasBreach && u < 0.52) {
        const dAng = wrapAngleDiff(theta, s.breachAngle);
        const chute = Math.exp(-(dAng * dAng) / (0.42 * 0.42)) * Math.pow(1 - u / 0.52, 1.5);
        h = Math.max(0, h - s.depressionDepthMeters * s.breachDepthFrac * chute);
      }
    } else {
      const t = rEff / rCrater;
      const bowl = smoothstep(0.28, 0.96, t);
      const floorH = Math.max(40, s.rimHeightMeters - s.depressionDepthMeters);
      h = floorH + (rimH - floorH) * bowl;
      if (s.hasBreach) {
        const dAng = wrapAngleDiff(theta, s.breachAngle);
        const notch = Math.exp(-(dAng * dAng) / (0.42 * 0.42)) * smoothstep(0.35, 0.95, t);
        h -= s.depressionDepthMeters * s.breachDepthFrac * notch;
      }
      if (s.domeEnabled && t < 0.44) {
        const du = t / 0.44;
        h += s.domeHeightMeters * Math.pow(1 - du * du, 1.5);
      }
      if (h < 40) h = 40;
    }
  }

  if (s.paraCount >= 1) {
    h += cinderConeWithCrater(rx - s.para1X, ry - s.para1Y, s.para1R, s.para1H);
  }
  if (s.paraCount >= 2) {
    h += cinderConeWithCrater(rx - s.para2X, ry - s.para2Y, s.para2R, s.para2H);
  }
  return h;
}

function evalCaldera(s: VolcanoReliefSpec, rx: number, ry: number): number {
  const ex = rx;
  const ey = ry / s.aspect;
  const rawR = Math.hypot(ex, ey);
  const theta = rawR > 1e-12 ? Math.atan2(ey, ex) : 0;
  const scallop =
    1 +
    0.065 * Math.cos(2 * theta + s.wobblePhase2) +
    0.055 * Math.cos(3 * theta + s.wobblePhase3) +
    0.032 * Math.cos(5 * theta + s.wobblePhase5);
  const rEff = rawR / scallop;
  const rCal = s.innerRadius;
  const rBase = s.baseRadius;
  if (rEff >= rBase) return 0;

  const rimMod =
    1 +
    0.11 * Math.cos(2 * theta + s.wobblePhase3) +
    0.07 * Math.cos(3 * theta + s.wobblePhase5);
  const rimH = s.rimHeightMeters * rimMod;
  const floorH = Math.max(90, s.rimHeightMeters - s.depressionDepthMeters);

  let h: number;
  if (rEff > rCal) {
    const u = (rEff - rCal) / (rBase - rCal);
    const apron = rimH * Math.pow(1 - u, 1.42);
    const gullyEnv = Math.sin(Math.PI * u) * (1 - u);
    const gully =
      s.barrancoAmp *
      rimH *
      gullyEnv *
      Math.sin(s.barrancoCount * theta + s.barrancoPhase + 0.4 * u);
    h = Math.max(0, apron + gully);
  } else {
    const t = rEff / rCal;
    const cliff = smoothstep(0.74, 0.98, t);
    const talus = 0.08 * smoothstep(0.62, 0.76, t) * (1 - smoothstep(0.76, 0.92, t));
    const wallBlend = clamp01(cliff + talus);
    h = floorH + (rimH - floorH) * wallBlend;

    if (s.domeEnabled) {
      const domeH = cinderConeWithCrater(rx - s.domeOffX, ry - s.domeOffY, s.domeRadius, s.domeHeightMeters);
      h += domeH * (1 - smoothstep(0.78, 0.94, t));
    }
  }
  return h;
}

function evalShield(s: VolcanoReliefSpec, rx: number, ry: number): number {
  const rawR = Math.hypot(rx, ry);
  const rBase = s.baseRadius;
  if (rawR >= rBase * 1.06) return 0;

  const ex = rx;
  const ey = ry / s.aspect;
  const pitR = Math.hypot(ex, ey);
  const rPit = s.innerRadius;

  let h = 0;
  if (pitR > rPit) {
    const u = clamp01((rawR - rPit * s.aspect) / Math.max(1e-9, rBase - rPit * s.aspect));
    h = s.rimHeightMeters * Math.pow(1 - u * u, 1.45);
  } else {
    const t = pitR / rPit;
    const outerStep = smoothstep(0.76, 0.98, t);
    const innerStep = smoothstep(0.42, 0.64, t);
    const wallFrac = 0.56 * outerStep + 0.44 * innerStep;
    h = s.rimHeightMeters - s.depressionDepthMeters * (1 - wallFrac);
    // Nested Halemaumau-style eccentric inner collapse pit
    const pd = Math.hypot(rx - s.domeOffX, ry - s.domeOffY);
    if (pd < s.domeRadius) {
      const pt = pd / s.domeRadius;
      h -= s.domeHeightMeters * (1 - smoothstep(0.55, 0.98, pt));
    }
    if (h < 60) h = 60;
  }

  // Radiating volcanic rift zones + small flank pit craters
  const evalRiftArm = (armAng: number): number => {
    const ca = Math.cos(armAng);
    const sa = Math.sin(armAng);
    const along = rx * ca + ry * sa;
    const across = Math.abs(-rx * sa + ry * ca);
    const startA = rPit * 1.15;
    const endA = rBase * 0.88;
    if (along <= startA || along >= endA) return 0;
    const wArm = rBase * 0.14;
    if (across >= wArm * 2.6) return 0;
    const uA = (along - startA) / (endA - startA);
    const env = smoothstep(0, 0.16, uA) * Math.pow(1 - uA, 1.35);
    const ridge = s.rimHeightMeters * 0.14 * env * Math.exp(-(across * across) / (wArm * wArm));
    return ridge;
  };

  h += evalRiftArm(0);
  h += evalRiftArm(s.armAngle1);
  if (s.armCount >= 3) h += evalRiftArm(s.armAngle2);

  if (s.paraCount >= 1) {
    const d1 = Math.hypot(rx - s.para1X, ry - s.para1Y);
    if (d1 < s.para1R) {
      const t = d1 / s.para1R;
      const rim = Math.exp(-Math.pow((t - 0.82) / 0.18, 2)) * s.para1H * 0.35;
      const pit = s.para1H * (1 - smoothstep(0.45, 0.85, t));
      h = Math.max(40, h + rim - pit);
    }
  }
  if (s.paraCount >= 2) {
    const d2 = Math.hypot(rx - s.para2X, ry - s.para2Y);
    if (d2 < s.para2R) {
      const t = d2 / s.para2R;
      const rim = Math.exp(-Math.pow((t - 0.82) / 0.18, 2)) * s.para2H * 0.35;
      const pit = s.para2H * (1 - smoothstep(0.45, 0.85, t));
      h = Math.max(40, h + rim - pit);
    }
  }
  return h;
}

function evalRiftFissure(s: VolcanoReliefSpec, rx: number, ry: number): number {
  const halfLen = s.baseRadius;
  const absAlong = Math.abs(rx);
  if (absAlong >= halfLen) return 0;

  const uL = absAlong / halfLen;
  const envL = Math.pow(1 - uL * uL, 1.45);
  const centerY = s.curveAmp * Math.sin((Math.PI * rx) / halfLen);
  const dy = ry - centerY;
  const absAcross = Math.abs(dy);
  const halfApron = halfLen * s.aspect;
  if (absAcross >= halfApron) return 0;

  const halfTrench = s.innerRadius;
  let profile: number;
  if (absAcross > halfTrench) {
    const uW = (absAcross - halfTrench) / (halfApron - halfTrench);
    const apron = s.rimHeightMeters * Math.pow(1 - uW, 1.48);
    const rampart = s.rimHeightMeters * 0.14 * Math.exp(-Math.pow(uW / 0.14, 2));
    profile = apron + rampart;
  } else {
    const t = absAcross / halfTrench;
    const scarp = smoothstep(0.42, 0.96, t);
    profile = s.rimHeightMeters * 1.14 - s.depressionDepthMeters * (1 - scarp);
  }

  let h = Math.max(0, profile * envL);

  // Beaded Lakagigar-style crater row along the sinuous fissure axis
  const count = s.ventCount;
  const ventR = halfTrench * 1.08;
  for (let i = 0; i < count; i++) {
    const frac = count > 1 ? -0.58 + (1.16 * i) / (count - 1) : 0;
    const vx = frac * halfLen;
    const vy = s.curveAmp * Math.sin(Math.PI * frac);
    const vd = Math.hypot(rx - vx, ry - vy);
    if (vd < ventR) {
      const vt = vd / ventR;
      const coneRim = Math.exp(-Math.pow((vt - 0.68) / 0.24, 2)) * s.rimHeightMeters * 0.24;
      const ventPit = s.depressionDepthMeters * 0.42 * (1 - smoothstep(0.32, 0.68, vt));
      h = Math.max(30, h + (coneRim - ventPit) * envL);
    }
  }
  return h;
}

/** Evaluates a single volcano's elevation contribution (meters, >= 0) at canonical (cx, cy). */
export function sampleVolcanoSpecCanonical(spec: VolcanoReliefSpec, cx: number, cy: number): number {
  const dx = cx - spec.cx;
  const dy = cy - spec.cy;
  if (dx * dx + dy * dy >= spec.outerRadius * spec.outerRadius) return 0;
  const rx = dx * spec.cosRot + dy * spec.sinRot;
  const ry = -dx * spec.sinRot + dy * spec.cosRot;
  switch (spec.kind) {
    case 'stratovolcano':
      return evalStratovolcano(spec, rx, ry);
    case 'caldera':
      return evalCaldera(spec, rx, ry);
    case 'shield':
      return evalShield(spec, rx, ry);
    case 'rift-fissure':
      return evalRiftFissure(spec, rx, ry);
  }
}
