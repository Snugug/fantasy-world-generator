// Procedural Earth-like supercontinent plate assembly for `pangea`:
// Generates centered, varied supercontinents across three real geological modes:
//   - Mode 0 (Pangaea A / Crescent): 3 welded cratons curving around a deep lateral Tethyan gulf
//   - Mode 1 (Pangaea B / Sheared): 3–4 welded cratons in an oblique offset configuration
//   - Mode 2 (Compact / Lobed Rodinia-like): 4 welded cratons with broad lobes and coastal bights
// Every mode centers its continental assembly around (0.50*R, 0.50) with no edge wrapping,
// builds strong interior continent–continent collision sutures, and gives only 1 (occasionally 2)
// outer oceanic plates strong active subduction so coastal mountains only form where kinematics
// justify them (never ringing the entire coastline).
import type { Prng, TectonicCrustKind } from '@fantasy-maps/core';
import { clamp, type ContinentTier, type InternalPlate } from './build-warp-grid.js';

export type AddPlateFn = (
  cx: number,
  cy: number,
  crustKind: TectonicCrustKind,
  vx: number,
  vy: number,
  weight?: number,
  subSeedSpread?: number,
  tier?: ContinentTier,
  hemisphere?: -1 | 0 | 1,
) => InternalPlate;

interface CratonSpec {
  u: number;
  v: number;
  vx: number;
  vy: number;
  weight: number;
  spread: number;
  tier: ContinentTier;
  extraSeeds?: Array<{ u: number; v: number; weight: number }>;
}

export function addPangeaPlates(R: number, rng: Prng, addPlate: AddPlateFn): void {
  const modeRoll = rng.next();
  const mode = modeRoll < 0.45 ? 0 : modeRoll < 0.75 ? 1 : 2;
  const tilt = rng.range(-0.14, 0.14);
  const gulfY = 0.50 + rng.range(-0.05, 0.05);
  const cratons: CratonSpec[] = [];

  if (mode === 0) {
    // Mode 0: Classic C-shaped / Crescent Pangaea A archetype (centered around u=0.50, v=0.50)
    const southLarger = rng.next() < 0.7;
    const northW = southLarger ? rng.range(0.96, 1.06) : rng.range(1.06, 1.14);
    const southW = southLarger ? rng.range(1.06, 1.15) : rng.range(0.96, 1.06);

    // Northern super-block (Laurussia-like) converging S-SE into southern block
    const northStep = rng.next() < 0.5 ? 1 : -1;
    cratons.push({
      u: 0.41 + rng.range(-0.025, 0.025),
      v: 0.65 + northStep * 0.045 + tilt * 0.14,
      vx: rng.range(0.08, 0.24),
      vy: -rng.range(0.50, 0.70),
      weight: northW,
      spread: 0.14,
      tier: 'primary',
      extraSeeds: [{ u: 0.37, v: gulfY + 0.05, weight: 0.92 }],
    });
    // Southern super-block (Gondwana-like) converging N-NW, with curving eastern horn
    cratons.push({
      u: 0.44 + rng.range(-0.025, 0.025),
      v: 0.32 - tilt * 0.16,
      vx: rng.range(-0.14, 0.12),
      vy: rng.range(0.52, 0.72),
      weight: southW,
      spread: 0.15,
      tier: 'primary',
      extraSeeds: [{ u: 0.65 + rng.range(-0.03, 0.03), v: 0.29 - tilt * 0.10, weight: 0.90 }],
    });
    // Northeastern welded wing (Siberia-like) colliding W-SW into northern block -> Uralian suture
    cratons.push({
      u: 0.65 + rng.range(-0.03, 0.03),
      v: 0.69 - northStep * 0.05 + tilt * 0.12,
      vx: -rng.range(0.46, 0.66),
      vy: -rng.range(0.18, 0.36),
      weight: rng.range(0.88, 0.96),
      spread: 0.13,
      tier: 'secondary',
    });
  } else if (mode === 1) {
    // Mode 1: Oblique / Sheared Pangaea B archetype — offset northern & southern cratons
    // with a sweeping diagonal collision suture and asymmetric lateral gulf
    cratons.push({
      u: 0.38 + rng.range(-0.03, 0.03),
      v: 0.63 + rng.range(-0.04, 0.04),
      vx: rng.range(0.32, 0.52),
      vy: -rng.range(0.42, 0.62),
      weight: rng.range(1.02, 1.12),
      spread: 0.15,
      tier: 'primary',
      extraSeeds: [{ u: 0.52, v: 0.68, weight: 0.88 }],
    });
    cratons.push({
      u: 0.58 + rng.range(-0.03, 0.03),
      v: 0.36 + rng.range(-0.04, 0.04),
      vx: -rng.range(0.32, 0.52),
      vy: rng.range(0.42, 0.62),
      weight: rng.range(1.04, 1.14),
      spread: 0.15,
      tier: 'primary',
      extraSeeds: [{ u: 0.43, v: 0.31, weight: 0.88 }],
    });
    cratons.push({
      u: 0.66 + rng.range(-0.03, 0.03),
      v: 0.62 + rng.range(-0.04, 0.04),
      vx: -rng.range(0.44, 0.62),
      vy: -rng.range(0.14, 0.30),
      weight: rng.range(0.84, 0.94),
      spread: 0.12,
      tier: 'secondary',
    });
  } else {
    // Mode 2: Broad Lobed / Rodinia-like supercontinent — 4 cratons welded around a central core
    const ang0 = rng.range(0.0, Math.PI * 0.5);
    const offsets: Array<[number, number, ContinentTier]> = [
      [Math.cos(ang0) * 0.14, Math.sin(ang0) * 0.15, 'primary'],
      [Math.cos(ang0 + 1.65) * 0.15, Math.sin(ang0 + 1.65) * 0.16, 'primary'],
      [Math.cos(ang0 + 3.20) * 0.14, Math.sin(ang0 + 3.20) * 0.15, 'secondary'],
      [Math.cos(ang0 + 4.75) * 0.15, Math.sin(ang0 + 4.75) * 0.15, 'secondary'],
    ];
    for (const [du, dv, tier] of offsets) {
      const len = Math.hypot(du, dv) || 1;
      const spd = rng.range(0.48, 0.68);
      cratons.push({
        u: clamp(0.50 + du + rng.range(-0.025, 0.025), 0.30, 0.70),
        v: clamp(0.50 + dv + rng.range(-0.025, 0.025), 0.28, 0.72),
        // Converge inward toward the supercontinent center -> intersecting interior collision sutures
        vx: (-du / len) * spd + rng.range(-0.10, 0.10),
        vy: (-dv / len) * spd + rng.range(-0.10, 0.10),
        weight: tier === 'primary' ? rng.range(0.98, 1.08) : rng.range(0.88, 0.98),
        spread: 0.13,
        tier,
      });
    }
  }

  // Re-center continental cluster cleanly around (0.50, 0.50) ± tiny organic offset so
  // the supercontinent is always centered in the map without horizontal/vertical drift.
  let sumU = 0;
  let sumV = 0;
  for (const c of cratons) {
    sumU += c.u;
    sumV += c.v;
  }
  const shiftU = 0.50 + rng.range(-0.02, 0.02) - sumU / cratons.length;
  const shiftV = 0.50 + rng.range(-0.02, 0.02) - sumV / cratons.length;

  for (const c of cratons) {
    const cu = clamp(c.u + shiftU, 0.28, 0.72);
    const cv = clamp(c.v + shiftV, 0.24, 0.76);
    const plate = addPlate(cu * R, cv, 'continental', c.vx, c.vy, c.weight, c.spread, c.tier);
    if (c.extraSeeds) {
      for (const es of c.extraSeeds) {
        plate.seeds.push({
          x: clamp(es.u + shiftU, 0.26, 0.74) * R,
          y: clamp(es.v + shiftV, 0.22, 0.78),
          weight: es.weight,
        });
      }
    }
  }

  // Surrounding Panthalassic & embayment oceanic plates.
  // Pick ONE active subducting outer flank per seed (0 = South/Gondwanide, 1 = West/Cordilleran,
  // 2 = North-East) so coastal subduction ranges ONLY form where plate kinematics genuinely
  // drive convergence — leaving the majority of the supercontinent perimeter as passive coastline.
  const activeSubFlank = rng.int(0, 2);

  // Eastern embayment / Paleo-Tethys oceanic plate (deep wedge in Mode 0, lateral ocean in Modes 1-2)
  const embU = mode === 0 ? 0.79 : mode === 1 ? 0.85 : 0.92;
  const embV = mode === 0 ? clamp(gulfY + shiftV, 0.42, 0.58) : 0.50 + rng.range(-0.08, 0.08);
  const embSub = activeSubFlank === 2;
  const pEast = addPlate(
    embU * R,
    embV,
    'oceanic',
    embSub ? -rng.range(0.55, 0.75) : rng.range(0.05, 0.22),
    embSub ? rng.range(0.18, 0.36) : rng.range(-0.14, 0.14),
    mode === 0 ? 1.00 : 1.04,
    0.15,
    'none',
  );
  if (mode === 0) {
    // Inner Tethys gulf wedge biting organically between the northern and southern horns
    pEast.seeds.push({
      x: clamp(0.64 + shiftU, 0.56, 0.72) * R,
      y: embV,
      weight: rng.range(0.82, 0.90),
    });
  } else if (mode === 1) {
    // Asymmetric embayment on the eastern-northern or western-southern flank
    pEast.seeds.push({
      x: clamp(0.76 + shiftU * 0.5, 0.68, 0.84) * R,
      y: clamp(0.50 + rng.range(-0.14, 0.14), 0.34, 0.66),
      weight: 0.84,
    });
  }

  // Western Panthalassa oceanic plate (with organic Phosphoria-style coastal bight)
  const westSub = activeSubFlank === 1;
  const pWest = addPlate(
    0.05 * R,
    0.50 + rng.range(-0.07, 0.07),
    'oceanic',
    westSub ? rng.range(0.62, 0.84) : -rng.range(0.06, 0.20),
    rng.range(-0.14, 0.14),
    1.10,
    0.22,
    'none',
  );
  pWest.seeds.push({
    x: rng.range(0.14, 0.22) * R,
    y: rng.range(0.28, 0.72),
    weight: 0.74,
  });

  // Southern Panthalassa oceanic plate (Gondwanide/Samfrau margin when activeSubFlank === 0,
  // with organic austral coastal bight so the southern rim never forms a flat horizontal shelf)
  const southSub = activeSubFlank === 0;
  const pSouth = addPlate(
    0.50 * R + rng.range(-0.05, 0.05) * R,
    -0.05,
    'oceanic',
    rng.range(-0.14, 0.14),
    southSub ? rng.range(0.62, 0.82) : -rng.range(0.06, 0.20),
    1.08,
    0.22,
    'none',
  );
  pSouth.seeds.push({
    x: rng.range(0.32, 0.68) * R,
    y: rng.range(0.14, 0.21),
    weight: 0.82,
  });

  // Northern Panthalassa oceanic plate (passive shelf / glancing margin with organic boreal bight)
  const pNorth = addPlate(
    0.50 * R + rng.range(-0.05, 0.05) * R,
    1.07,
    'oceanic',
    rng.range(-0.16, 0.16),
    rng.range(0.06, 0.22),
    1.06,
    0.22,
    'none',
  );
  pNorth.seeds.push({
    x: rng.range(0.32, 0.68) * R,
    y: rng.range(0.79, 0.86),
    weight: 0.82,
  });

  // Far-eastern outer Panthalassa oceanic plate (balances framing & spawns occasional outer arc)
  addPlate(
    1.08 * R,
    0.50 + rng.range(-0.07, 0.07),
    'oceanic',
    -rng.range(0.32, 0.52),
    rng.range(-0.14, 0.14),
    1.02,
    0.22,
    'none',
  );
}
