import { clamp, plateVelocityAt, smoothstep } from './build-warp-grid.js';
import { extractTectonicBoundaries } from './extract-tectonic-boundaries.js';
import { selectVolcanoes } from './finalize-tectonic-volcanoes.js';
import type { TectonicTopologyFindNearestCell } from './find-nearest-cell.js';
import type { GenerateTectonicTopologyArgs } from './generate-tectonic-topology-args.js';
import type { TectonicTopologySculptBeltRanges } from './sculpt-belt-ranges.js';
import type { TectonicTopologySculptTectonicRidge } from './sculpt-tectonic-ridge.js';

/** Part of `generateTectonicTopology`: `plateCounts`. */
export function tectonicTopologyPlateCounts(
  args: GenerateTectonicTopologyArgs, findNearestCellPart: TectonicTopologyFindNearestCell,
  sculptTectonicRidgePart: TectonicTopologySculptTectonicRidge, sculptBeltRangesPart: TectonicTopologySculptBeltRanges,
) {
  const { gen, state } = args;
  const {
    boundaryEdgeSegs, cellU, cellV, cellX, cellY, collisionField, crustTypeArr, detailNoise, flipX, flipY, hotspots, mesh, n, nameRng,
    noise, plateIdArr, plates, regime, ridgeField, riftClearField, riftField, subArcField, subContField, subOceanField, tpl,
    transformField,
  } = findNearestCellPart;
  const { continentsStraitBlock } = sculptTectonicRidgePart;
  const { arcScale, seismicArr, volcanoCandidateScore, volcanoCandidateSetting } = sculptBeltRangesPart;
  for (let c = 0; c < n; c++) {
    const x = cellX[c]!;
    const y = cellY[c]!;
    const u = cellU[c]!;
    const v = cellV[c]!;
    let h = gen.h[c]!;
    const isOcean = h < 19.5;
    const fbmMed = detailNoise.fbm(x * 7.6 - 2.1, y * 7.6 + 5.7, 2);
    const ridgeN = detailNoise.ridge(x * 8.4 + 1.5, y * 8.4 - 6.2, 3);
    const arcBead = detailNoise.fbm(x * 12.0 - 4.2, y * 12.0 + 8.6, 2) * 0.5 + 0.5;

    let seis = 0;
    let volcScore = volcanoCandidateScore[c]!;
    let volcSetting = volcanoCandidateSetting[c]!;

    // Mid-ocean ridge bathymetry (stays cleanly underwater)
    const dRidge = ridgeField.dist[c]!;
    if (isOcean && dRidge < 0.22) {
      const iRidge = ridgeField.intensity[c]!;
      const thermal = Math.exp(-dRidge / 0.09);
      const axialNotch = dRidge < 0.014 ? -1.6 * (1 - dRidge / 0.014) : 0;
      h = Math.min(16.5, h + (5.8 * thermal + axialNotch) * (0.65 + 0.35 * iRidge));
      seis = Math.max(seis, (64 + 38 * iRidge) * Math.exp(-dRidge / 0.03));
    }

    // Divergent spreading clearance ONLY on non-`continents` regimes (`shattered`, `fractious`);
    // `continents` grows each continent independently in open ocean with ZERO eraser channels!
    if (tpl !== 'continents' && tpl !== 'continent' && regime.riftClearance > 0.02) {
      const dClear = riftClearField.dist[c]!;
      const pid = plateIdArr[c]!;
      const bankMod = clamp(
        0.98 + 0.56 * noise.fbm(x * 2.8 + pid * 3.7, y * 2.8 - pid * 2.9, 3),
        0.48,
        1.55,
      );
      const effClear = regime.riftClearance * bankMod;
      if (dClear < effClear) {
        const tClear = smoothstep(effClear, effClear * 0.08, dClear);
        const oceanFloor = 5.0 + Math.max(0, fbmMed) * 3.8;
        h = h * (1 - tClear) + Math.min(h, oceanFloor) * tClear;
      }
    }

    // Offshore subduction trench
    const dSubOcean = subOceanField.dist[c]!;
    if (isOcean && dSubOcean < 0.095) {
      const iSub = subOceanField.intensity[c]!;
      const trench = Math.exp(-Math.pow((dSubOcean - 0.026) / 0.024, 2));
      h -= 3.8 * trench * iSub;
      seis = Math.max(seis, (182 + 70 * iSub) * Math.exp(-dSubOcean / 0.04));
    }

    // Subduction zone seismicity & volcanic arc score on overriding continental plate
    const dSubCont = subContField.dist[c]!;
    if (dSubCont < 0.20 && !isOcean) {
      const iSub = Math.max(0.45, subContField.intensity[c]!);
      seis = Math.max(seis, (175 + 78 * iSub) * Math.exp(-dSubCont / 0.072));
      const arcBand = Math.exp(-Math.pow((dSubCont - 0.068) / 0.036, 2));
      const vSub = arcBand * iSub * (0.45 + 0.55 * ridgeN);
      if (vSub > volcScore) {
        volcScore = vSub;
        volcSetting = 1;
      }
    }

    // Beaded oceanic volcanic island arc (compact volcanic cones well inside the water rim)
    const dArc = subArcField.dist[c]!;
    const arcRimOk =
      (!regime.seaRinged || Math.min(u, 1 - u, v, 1 - v) > 0.11) &&
      (!continentsStraitBlock.now || continentsStraitBlock.now[c] === 0);
    if (isOcean && dArc < 0.11 && arcRimOk) {
      const iArc = Math.max(0.40, subArcField.intensity[c]!);
      const arcBand = Math.exp(-Math.pow((dArc - 0.040) / 0.016, 2));
      const submergedRidge = 6.5 * arcBand * iArc;
      const islandCone = smoothstep(0.62, 0.88, arcBead * 0.68 + ridgeN * 0.36);
      const emergentPeak = 20.0 * islandCone * arcBand * iArc * arcScale;
      h += submergedRidge + emergentPeak;
      seis = Math.max(seis, (152 + 70 * iArc) * Math.exp(-dArc / 0.045));
      const vArc = arcBand * iArc * islandCone;
      if (vArc > volcScore) {
        volcScore = vArc;
        volcSetting = 2;
      }
    }

    // Collision belt seismicity
    const dColl = collisionField.dist[c]!;
    if (dColl < 0.18 && !isOcean) {
      const iColl = Math.max(0.45, collisionField.intensity[c]!);
      seis = Math.max(seis, (150 + 82 * iColl) * Math.exp(-dColl / 0.072));
    }

    // Continental rift valley (gentle East-African-Rift trough + shoulders, NEVER an atoll lagoon!)
    const dRift = riftField.dist[c]!;
    if (dRift < 0.095 && !isOcean) {
      const iRift = riftField.intensity[c]!;
      const valley = Math.exp(-dRift / 0.018);
      const shoulder = Math.exp(-Math.pow((dRift - 0.040) / 0.022, 2));
      h = Math.max(21.2, h - 6.5 * valley * iRift) + 5.5 * shoulder * iRift;
      seis = Math.max(seis, (108 + 52 * iRift) * Math.exp(-dRift / 0.045));
      const vRift = (0.72 * valley + 0.48 * shoulder) * iRift;
      if (vRift > volcScore) {
        volcScore = vRift;
        volcSetting = 3;
      }
    }

    // Transform fault scarp & linear seismic zone
    const dTrans = transformField.dist[c]!;
    if (dTrans < 0.065) {
      const iTrans = transformField.intensity[c]!;
      const scarp = Math.exp(-dTrans / 0.018);
      h += (fbmMed > 0 ? 3.2 : -2.8) * scarp * iTrans;
      seis = Math.max(seis, (136 + 68 * iTrans) * Math.exp(-dTrans / 0.032));
    }

    // Mantle hotspot volcanic chains
    if (arcRimOk) {
      for (let hi = 0; hi < hotspots.length; hi++) {
        const hs = hotspots[hi]!;
        const plate = plates[hs.plateIdx]!;
        const [pvx, pvy] = plateVelocityAt(plate, hs.x, hs.y);
        const pLen = Math.hypot(pvx, pvy) || 1;
        const dirX = pvx / pLen;
        const dirY = pvy / pLen;
        const dx = x - hs.x;
        const dy = y - hs.y;
        const along = dx * dirX + dy * dirY;
        const across = Math.abs(-dx * dirY + dy * dirX);
        if (along >= -0.04 && along <= hs.trailLen && across < 0.055) {
          const age = clamp(along / hs.trailLen, 0, 1);
          const pulse = 0.52 + 0.48 * Math.cos(along * 74.0 + hi * 2.1);
          const swell = Math.exp(-(across * across) / 0.00048) * (1 - age * 0.72) * pulse;
          const headBonus = Math.exp(-(dx * dx + dy * dy) / 0.00072);
          const boost = (15.5 * swell + 20.0 * headBonus) * hs.strength;
          h += boost;
          if (headBonus > 0.35 || (swell > 0.45 && age < 0.55)) {
            const vHs = Math.max(headBonus, swell * 0.85) * hs.strength;
            if (vHs > volcScore) {
              volcScore = vHs;
              volcSetting = 4;
            }
          }
          seis = Math.max(seis, 68 * headBonus * hs.strength);
        }
      }
    }

    gen.h[c] = clamp(h, 0, 97);
    const seisNoise = 0.88 + 0.24 * detailNoise.noise2D(x * 9.0 + 3.1, y * 9.0 - 2.7);
    seismicArr[c] = Math.round(clamp(seis * seisNoise, 0, 255));
    volcanoCandidateScore[c] = volcScore;
    volcanoCandidateSetting[c] = volcSetting;
  }
  // 5. Authentic FMG coastal detail & smooth!
  //    Gives crisp multi-scale fractal bays, headlands & peninsulas while keeping interiors solid!
  gen.applyCoastalDetail(tpl === 'continents' || tpl === 'continent' ? 11.0 : 10.0);
  gen.smooth(2.0);
  if (tpl === 'pangea') {
    // Organic FBM-warped elliptical Panthalassic outer ocean guard: guarantees open ocean framing
    // all around without flat box edges, zero-floor collapse, or flat constant-height plateaus.
    for (let c = 0; c < n; c++) {
      const cu = cellU[c]!;
      const cv = cellV[c]!;
      const rawEdge = Math.min(cu, 1 - cu, cv, 1 - cv);
      const dxE = (cu - 0.5) * 2;
      const dyE = (cv - 0.5) * 2;
      const ellipClear = (1 - Math.hypot(dxE, dyE)) * 0.5;
      const edgeWarp = 0.065 * noise.fbm(cellX[c]! * 2.1 + 1.9, cellY[c]! * 2.1 - 2.3, 3);
      const effClear = ellipClear + edgeWarp;
      const abyss = 2.6 + 1.6 * (0.5 + 0.5 * detailNoise.fbm(cellX[c]! * 3.8 - 1.3, cellY[c]! * 3.8 + 2.7, 2));
      if (mesh.cellBoundaryFlags[c] === 1 || rawEdge < 0.052) {
        gen.h[c] = Math.min(gen.h[c]!, abyss);
      } else if (effClear < 0.095) {
        const t = smoothstep(0.0, 0.095, effClear);
        gen.h[c] = Math.min(gen.h[c]!, abyss + (gen.h[c]! - abyss) * t);
      }
    }
  } else if (tpl === 'shattered') {
    gen.mask(1.12);
  } else if (regime.seaRinged) {
    // Gentle outer sea-ringed boundary guard (the FBM coastal indent mask already ran before Step 4B,
    // so mountain peaks keep their full un-squished alpine elevation!).
    for (let c = 0; c < n; c++) {
      const rawEdge = Math.min(cellU[c]!, 1 - cellU[c]!, cellV[c]!, 1 - cellV[c]!);
      if (mesh.cellBoundaryFlags[c] === 1 || rawEdge < 0.018) {
        gen.h[c] = Math.min(gen.h[c]!, 6.0);
      } else if (rawEdge < 0.055) {
        const t = smoothstep(0.018, 0.055, rawEdge);
        gen.h[c] = 5.0 + (gen.h[c]! - 5.0) * t;
      }
      // Keep existing shallow-sea cells in narrow inter-continental straits strictly underwater
      // (<= 15.0 turquoise shelf, invisible!) so `applyCoastalDetail` / `smooth` / `calibrateSeaContour`
      // never weld two capes together!
      if (continentsStraitBlock.now && continentsStraitBlock.now[c] === 1 && gen.h[c]! >= 15.8) {
        gen.h[c] = 15.0;
      }
    }
  }
  // Sync per-cell crust type from sculpted terrain
  for (let c = 0; c < n; c++) {
    const h = gen.h[c]!;
    if (h >= 20) crustTypeArr[c] = 2;
    else if (h >= 12) crustTypeArr[c] = 1;
    else crustTypeArr[c] = 0;
  }
  // 6. Populate lean `TectonicPlate[]` metadata
  const plateCounts = new Uint32Array(plates.length + 1);
  for (let c = 0; c < n; c++) {
    plateCounts[plateIdArr[c]!] = plateCounts[plateIdArr[c]!]! + 1;
  }
  state.tectonicPlates = [];
  for (const p of plates) {
    const cnt = plateCounts[p.id]!;
    if (cnt === 0) continue;
    const speed = Math.hypot(p.vx, p.vy) || 1;
    const normScale = Math.min(1, speed);
    const outVx = (flipX ? -p.vx : p.vx) * (normScale / speed);
    const outVy = (flipY ? -p.vy : p.vy) * (normScale / speed);
    state.tectonicPlates.push({
      id: p.id,
      name: p.name,
      crustKind: p.crustKind,
      velocityX: Math.round(outVx * 1000) / 1000,
      velocityY: Math.round(outVy * 1000) / 1000,
      cellFraction: cnt / n,
    });
  }
  // 7. Extract smoothed `TectonicBoundary[]` polylines
  state.tectonicBoundaries = extractTectonicBoundaries(mesh, boundaryEdgeSegs);
  // 8. Place well-spaced, named `Volcano[]` along subduction arcs, island arcs, rifts, and hotspots
  state.volcanoes = selectVolcanoes(
    mesh,
    cellX,
    cellY,
    gen.h,
    plateIdArr,
    crustTypeArr,
    volcanoCandidateScore,
    volcanoCandidateSetting,
    regime.volcanoCount,
    nameRng,
  );
}

export type TectonicTopologyPlateCounts = ReturnType<typeof tectonicTopologyPlateCounts>;
