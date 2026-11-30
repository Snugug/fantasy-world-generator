import type { RegimePlatesAddPlate } from './add-plate.js';
import type { BuildRegimePlatesArgs } from './build-regime-plates-args.js';
import { clamp, type ContinentTier, type InternalPlate } from './build-warp-grid.js';

/** Part of `buildRegimePlates`: `hsCount`. */
export function regimePlatesHsCount(args: BuildRegimePlatesArgs, addPlatePart: RegimePlatesAddPlate) {
  const { R, rng, template } = args;
  const { addPlate, divergentPairs, pairKey } = addPlatePart;
  if (template === 'continents' || template === 'continent') {
    // 1. Place 2 or 3 generously separated continental centers across the interior canvas so every
    //    continent grows freely inside wide open ocean (NO cramped plates, NO straight eraser lines
    //    needed between continents!).
    const targetCont = rng.next() < 0.48 ? 2 : 3;
    const contCenters: Array<{ x: number; y: number }> = [];
    if (targetCont === 2) {
      const v1 = rng.range(0.28, 0.72);
      // Natural vertical stagger (diagonal or level) so 2-continent maps have huge visual variety
      const v2 = clamp(
        rng.next() < 0.6 ? 1 - v1 + rng.range(-0.18, 0.18) : rng.range(0.28, 0.72),
        0.26,
        0.74,
      );
      contCenters.push(
        { x: rng.range(0.19, 0.31) * R, y: v1 },
        { x: rng.range(0.69, 0.81) * R, y: v2 },
      );
    } else {
      // 3-continent wide organic triangle (randomly pointing north or south, shuffled order):
      // every pair of centers is 0.62..1.15 apart so all 3 continents sit in wide, natural open seas!
      const triFlip = rng.next() < 0.5 ? 1 : -1;
      const tri: Array<{ x: number; y: number }> = [
        {
          x: rng.range(0.15, 0.24) * R,
          y: triFlip > 0 ? rng.range(0.24, 0.44) : rng.range(0.56, 0.76),
        },
        {
          x: rng.range(0.43, 0.57) * R,
          y: triFlip > 0 ? rng.range(0.62, 0.78) : rng.range(0.22, 0.38),
        },
        {
          x: rng.range(0.76, 0.85) * R,
          y: triFlip > 0 ? rng.range(0.24, 0.46) : rng.range(0.54, 0.76),
        },
      ];
      for (let i = tri.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        const tmp = tri[i]!;
        tri[i] = tri[j]!;
        tri[j] = tmp;
      }
      contCenters.push(...tri);
    }

    // 2. Build interlocking Poisson-relaxed oceanic plates around & between the continents
    //    (NO round mid-ocean Pacific bubble, NO Earth clones).
    const oceanPts: Array<{ x: number; y: number }> = [];
    const cols = 4;
    const rows = 3;
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = ((gx + 0.5 + rng.range(-0.30, 0.30)) / cols) * (R * 1.06) - 0.03 * R;
        const py = ((gy + 0.5 + rng.range(-0.30, 0.30)) / rows) * 1.06 - 0.03;
        let tooClose = false;
        for (const cc of contCenters) {
          if (Math.hypot(px - cc.x, py - cc.y) < 0.28) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) oceanPts.push({ x: px, y: py });
      }
    }
    const minSep = Math.sqrt((R * 1.06 * 1.06) / (contCenters.length + oceanPts.length)) * 0.74;
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < oceanPts.length; i++) {
        let fx = 0;
        let fy = 0;
        const p = oceanPts[i]!;
        for (let j = 0; j < oceanPts.length; j++) {
          if (i === j) continue;
          const dx = p.x - oceanPts[j]!.x;
          const dy = p.y - oceanPts[j]!.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (d < minSep) {
            fx += (dx / d) * (minSep - d) * 0.35;
            fy += (dy / d) * (minSep - d) * 0.35;
          }
        }
        for (const cc of contCenters) {
          const dx = p.x - cc.x;
          const dy = p.y - cc.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (d < 0.30) {
            fx += (dx / d) * (0.30 - d) * 0.45;
            fy += (dy / d) * (0.30 - d) * 0.45;
          }
        }
        p.x = clamp(p.x + fx, -0.05 * R, 1.05 * R);
        p.y = clamp(p.y + fy, -0.05, 1.05);
      }
    }

    // 3. Create continental plates drifting radially away from their shared centroid (plus mild
    //    shear) so leading margins subduct into outer oceanic plates while interior oceans diverge!
    let meanCx = 0;
    let meanCy = 0;
    for (const cc of contCenters) {
      meanCx += cc.x;
      meanCy += cc.y;
    }
    meanCx /= Math.max(1, contCenters.length);
    meanCy /= Math.max(1, contCenters.length);
    const globalShear = rng.range(-0.18, 0.18);
    const contSpecs: Array<{ x: number; y: number; vx: number; vy: number }> = [];
    const contPlates: InternalPlate[] = [];

    for (let i = 0; i < contCenters.length; i++) {
      const cc = contCenters[i]!;
      const dx = cc.x - meanCx;
      const dy = cc.y - meanCy;
      const dLen = Math.hypot(dx, dy) || 1;
      const rx = dx / dLen;
      const ry = dy / dLen;
      const tx = -ry;
      const ty = rx;
      const speed = rng.range(0.56, 0.84);
      const tanDrift = rng.range(-0.24, 0.24) + globalShear;
      const vx = rx * speed + tx * tanDrift;
      const vy = ry * speed + ty * tanDrift;
      const tier: ContinentTier = i === 0 ? 'primary' : 'secondary';
      const weight = rng.range(1.12, 1.26);
      const p = addPlate(cc.x, cc.y, 'continental', vx, vy, weight, 0.13, tier, (dx >= 0 ? 1 : -1) as -1 | 1);
      contPlates.push(p);
      contSpecs.push({ x: cc.x, y: cc.y, vx, vy });
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }

    // 4. Assign oceanic plate velocities physically: leading oceanic plates subduct under advancing
    //    continents while central/trailing oceanic plates spread organically.
    const computeOceanicVelocity = (
      px: number,
      py: number,
      edgeClear: number,
      reachMult: number,
    ): [number, number] => {
      let bestLeadDot = -Infinity;
      let leadCont: { x: number; y: number; vx: number; vy: number } | null = null;
      for (const cSpec of contSpecs) {
        const dx = px - cSpec.x;
        const dy = py - cSpec.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d > minSep * reachMult) continue;
        const approach = (dx * cSpec.vx + dy * cSpec.vy) / d;
        if (approach > bestLeadDot) {
          bestLeadDot = approach;
          leadCont = cSpec;
        }
      }
      if (leadCont && bestLeadDot > 0.12) {
        const toCx = leadCont.x - px;
        const toCy = leadCont.y - py;
        const toLen = Math.hypot(toCx, toCy) || 1;
        const spd = rng.range(0.38, 0.64);
        const skew = rng.range(-0.24, 0.24);
        return [(toCx / toLen) * spd - (toCy / toLen) * skew, (toCy / toLen) * spd + (toCx / toLen) * skew];
      }
      const dx = px - meanCx;
      const dy = py - meanCy;
      const dLen = Math.hypot(dx, dy) || 1;
      const spd = edgeClear < 0.24 ? rng.range(0.26, 0.48) : rng.range(0.36, 0.60);
      const skew = rng.range(-0.35, 0.35);
      return [(dx / dLen) * spd - (dy / dLen) * skew, (dy / dLen) * spd + (dx / dLen) * skew];
    };

    for (const pt of oceanPts) {
      const u = pt.x / R;
      const v = pt.y;
      const edgeClear = Math.min(u, 1 - u, v, 1 - v);
      const [vx, vy] = computeOceanicVelocity(pt.x, pt.y, edgeClear, 1.95);
      addPlate(pt.x, pt.y, 'oceanic', vx, vy, rng.range(0.90, 1.06), 0.24, 'none', (pt.x >= meanCx ? 1 : -1) as -1 | 1);
    }

    // 4 lightweight outer abyssal rim plates beyond the frame
    const abyssalRims: Array<[number, number]> = [
      [-0.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [1.14 * R, 0.5 + rng.range(-0.12, 0.12)],
      [0.5 * R + rng.range(-0.12, 0.12) * R, 1.14],
      [0.5 * R + rng.range(-0.12, 0.12) * R, -0.14],
    ];
    for (const [ax, ay] of abyssalRims) {
      const [vx, vy] = computeOceanicVelocity(ax, ay, 0, 2.35);
      addPlate(ax, ay, 'oceanic', vx, vy, 0.78, 0.22, 'none', (ax >= meanCx ? 1 : -1) as -1 | 1);
    }
  } else if (template === 'pangea') {
    const cx = 0.50 * R;
    const cy = 0.50;
    const tilt = rng.range(-0.22, 0.22);
    addPlate(cx - 0.06 * R, cy + 0.20 + tilt * 0.2, 'continental', rng.range(-0.15, 0.22), -rng.range(0.45, 0.65), 1.15, 0.24, 'primary');
    addPlate(cx + 0.05 * R, cy - 0.20 - tilt * 0.2, 'continental', rng.range(-0.22, 0.15), rng.range(0.45, 0.65), 1.12, 0.24, 'primary');
    addPlate(0.95 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', -rng.range(0.45, 0.68), rng.range(-0.14, 0.14), 0.92, 0.22, 'none');
    addPlate(0.05 * R, 0.50 + rng.range(-0.1, 0.1), 'oceanic', rng.range(0.55, 0.80), rng.range(-0.16, 0.16), 0.94, 0.22, 'none');
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.15, 0.15), rng.range(0.05, 0.18), 0.90, 0.24, 'none');
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.05, 0.18), 0.90, 0.24, 'none');
  } else if (template === 'old-world') {
    const pEurasia = addPlate(0.68 * R, 0.78, 'continental', rng.range(-0.12, 0.16), -rng.range(0.42, 0.62), 1.24, 0.26, 'primary');
    const pAfrica = addPlate(0.70 * R, 0.18, 'continental', rng.range(-0.14, 0.14), rng.range(0.48, 0.68), 1.16, 0.24, 'secondary');
    addPlate(0.40 * R, 0.48 + rng.range(-0.05, 0.05), 'oceanic', -rng.range(0.28, 0.45), rng.range(0.18, 0.35), 0.74, 0.16, 'none');
    const pWestN = addPlate(0.06 * R, 0.72, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0.22, 'none');
    const pWestS = addPlate(0.08 * R, 0.24, 'oceanic', -rng.range(0.55, 0.80), rng.range(-0.14, 0.14), 1.04, 0.22, 'none');
    addPlate(1.24 * R, 0.50, 'oceanic', rng.range(0.10, 0.25), rng.range(-0.10, 0.10), 0.90, 0.22, 'none');
    addPlate(0.55 * R, -0.22, 'oceanic', rng.range(-0.15, 0.15), -rng.range(0.08, 0.20), 0.86, 0.22, 'none');
    divergentPairs.add(pairKey(pEurasia.id, pWestN.id));
    divergentPairs.add(pairKey(pAfrica.id, pWestS.id));
  } else if (template === 'shattered') {
    const fragCount = rng.int(6, 7);
    const cols = 3;
    const rows = Math.ceil(fragCount / cols);
    const contPlates: InternalPlate[] = [];
    for (let i = 0; i < fragCount; i++) {
      const gx = i % cols;
      const gy = Math.floor(i / cols);
      const px = ((gx + 0.5 + rng.range(-0.18, 0.18)) / cols) * R * 0.72 + 0.14 * R;
      const py = ((gy + 0.5 + rng.range(-0.18, 0.18)) / rows) * 0.68 + 0.16;
      const dx = px - 0.5 * R;
      const dy = py - 0.5;
      const len = Math.hypot(dx, dy) || 1;
      const vx = (dx / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      const vy = (dy / len) * rng.range(0.62, 0.92) + rng.range(-0.18, 0.18);
      contPlates.push(addPlate(px, py, 'continental', vx, vy, rng.range(0.84, 1.02), 0.12, 'micro'));
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.00 * R, 0.50, 'oceanic', 0.82, rng.range(-0.16, 0.16), 1.06, 0.22, 'none');
    addPlate(1.00 * R, 0.50, 'oceanic', -0.82, rng.range(-0.16, 0.16), 1.06, 0.22, 'none');
    addPlate(0.50 * R, 1.00, 'oceanic', rng.range(-0.16, 0.16), -0.78, 1.04, 0.22, 'none');
    addPlate(0.50 * R, 0.00, 'oceanic', rng.range(-0.16, 0.16), 0.78, 1.04, 0.22, 'none');
  } else {
    // fractious: active tectonic mosaic across open borders
    const contSpecs: Array<[number, number]> = [
      [0.14, 0.78],
      [0.54, 0.84],
      [0.92, 0.70],
      [0.18, 0.22],
      [0.58, 0.18],
      [0.92, 0.24],
    ];
    const contPlates: InternalPlate[] = [];
    for (const [bx, by] of contSpecs) {
      const px = (bx + rng.range(-0.08, 0.08)) * R;
      const py = by + rng.range(-0.08, 0.08);
      const ang = rng.range(0, Math.PI * 2);
      const spd = rng.range(0.45, 0.82);
      contPlates.push(addPlate(px, py, 'continental', Math.cos(ang) * spd, Math.sin(ang) * spd, rng.range(0.92, 1.12), 0.18, 'secondary'));
    }
    for (let i = 0; i < contPlates.length; i++) {
      for (let j = i + 1; j < contPlates.length; j++) {
        if ((i + j) % 2 === 1) divergentPairs.add(pairKey(contPlates[i]!.id, contPlates[j]!.id));
      }
    }
    addPlate(0.36 * R, 0.50 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.88, 0.20, 'none');
    addPlate(0.74 * R, 0.48 + rng.range(-0.08, 0.08), 'oceanic', rng.range(-0.45, 0.45), rng.range(-0.45, 0.45), 0.86, 0.20, 'none');
    addPlate(-0.08 * R, 0.50, 'oceanic', rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0.22, 'none');
    addPlate(1.08 * R, 0.50, 'oceanic', -rng.range(0.55, 0.82), rng.range(-0.2, 0.2), 0.94, 0.22, 'none');
    addPlate(0.50 * R, 1.16, 'oceanic', rng.range(-0.2, 0.2), rng.range(0.05, 0.2), 0.88, 0.22, 'none');
    addPlate(0.50 * R, -0.16, 'oceanic', rng.range(-0.2, 0.2), -rng.range(0.05, 0.2), 0.88, 0.22, 'none');
  }
  // Mantle hotspots (1-3 stationary plumes whose trails align with overriding plate drift)
  const hsCount = rng.int(1, 3);
  return { hsCount };
}

export type RegimePlatesHsCount = ReturnType<typeof regimePlatesHsCount>;
