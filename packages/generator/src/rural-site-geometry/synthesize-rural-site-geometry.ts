// `synthesizeRuralSiteGeometry`.
import { resolveParcelProduce } from '../city/cadastral-fields.js';
import { rectPoly, regularPoly } from '../city/geom-helpers.js';
import { ruralSiteGeometryBounds } from './bounds.js';
import { ruralSiteGeometryBuildEstateVoronoi } from './build-estate-voronoi.js';
import { ruralSiteGeometryFarmstead } from './farmstead.js';
import { toWorld } from './fence-material-for-style.js';
import { ruralSiteGeometryOrchardEstate } from './orchard-estate.js';
import { ruralSiteGeometryPushGround } from './push-ground.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';
import type { RealizedRuralSiteGeometry, RuralSite, WorldState } from '@fantasy-maps/core';

/**
 * Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
 * `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
 */
export function synthesizeRuralSiteGeometry(
  state: WorldState,
  site: RuralSite,
): RealizedRuralSiteGeometry {
  const args: SynthesizeRuralSiteGeometryArgs = { state, site };
  const pushGroundPart = ruralSiteGeometryPushGround(args);
  const buildEstateVoronoiPart = ruralSiteGeometryBuildEstateVoronoi(args, pushGroundPart);
  const {
    R, ang, biome, cosA, precip, pushEnclosure, pushGround, pushLane, pushWaterArea, pushWaterLine, rng, sinA, tempC,
  } = pushGroundPart;
  const { buildEstateVoronoi, primaryGood, pushBuilding, pushParcel, siteTypeLabel } = buildEstateVoronoiPart;
  switch (site.kind) {
    case 'farmstead': {
      ruralSiteGeometryFarmstead(args, pushGroundPart, buildEstateVoronoiPart);
      break;
    }

    case 'orchard-estate': {
      ruralSiteGeometryOrchardEstate(args, pushGroundPart, buildEstateVoronoiPart);
      break;
    }

    case 'pastoral-ranch': {
      const laneA = toWorld(-R * 1.15, -14, cosA, sinA);
      const laneB = toWorld(R * 1.15, -14, cosA, sinA);
      pushLane([laneA, laneB], 3.2, 11);
      const cells = buildEstateVoronoi(44, R * 1.12, laneA, laneB);
      const spLower = site.specialty.toLowerCase();
      const ranchPastureLabel = spLower.includes('horse')
        ? 'Horse Pasture'
        : spLower.includes('alpaca')
          ? 'Alpaca Pasture'
          : spLower.includes('sheep') || spLower.includes('wool') || spLower.includes('mutton')
            ? 'Sheep Pasture'
            : spLower.includes('dairy') || spLower.includes('milk') || spLower.includes('cheese')
              ? 'Dairy Pasture'
              : spLower.includes('reindeer') || spLower.includes('venison')
                ? 'Reindeer Range'
                : 'Cattle Pasture';
      cells.forEach((poly, idx) => {
        const isHay = idx % 5 === 4;
        pushGround(
          poly,
          'pasture',
          idx % 4,
          9,
          isHay ? 'Hay Meadow' : ranchPastureLabel,
          isHay ? 'livestock' : (primaryGood ?? 'livestock'),
          isHay ? 'Meadow' : 'Pasture',
        );
        pushEnclosure(poly, 1.3, 12);
      });
      const [px, py] = toWorld(-12, 42, cosA, sinA);
      pushWaterArea(regularPoly(10, 14, 0, px, py), 'pond', 11);
      // Stockyard pen, hay barn, shearing/dairy shed, steading house
      pushParcel(0, -14, 62, 40, 'industrial-yard', 1, true, 0, 'Stockyard', primaryGood, 'Stockyard');
      pushBuilding(-16, -10, 24, 13, 'barn', 'rect', 2, 1);
      pushBuilding(15, -8, 18, 12, 'barn', 'l', 2, 2);
      pushBuilding(2, -26, 16, 11, 'residential', site.style === 'nomadic' ? 'round' : 'rect', 1, 0);
      break;
    }

    case 'mine': {
      // Stepped open excavation / adit apron + tailings yard + ore-washing sluice + headframe & smelter
      const minePitLabel = `${site.specialty} Workings`;
      pushParcel(-38, 16, 128, 96, 'quarry-pit', 1, false, 0, minePitLabel, primaryGood, siteTypeLabel);
      pushParcel(-46, 20, 74, 54, 'quarry-pit', 2, false, 0, minePitLabel, primaryGood, siteTypeLabel);
      pushParcel(58, 0, 108, 86, 'industrial-yard', 0, true, 0, 'Mine Yard', primaryGood, siteTypeLabel);
      pushLane([toWorld(-30, 0, cosA, sinA), toWorld(R * 0.85, 0, cosA, sinA)], 4.0, 10);
      pushWaterLine(
        [toWorld(20, -48, cosA, sinA), toWorld(96, -48, cosA, sinA)],
        'canal',
        3.6,
        11,
      );
      pushBuilding(18, 10, 20, 16, 'mine-head', 'rect', 3, 2);
      pushBuilding(56, 14, 24, 16, 'smelter', 'l', 2, 3);
      pushBuilding(56, -16, 20, 12, 'warehouse', 'rect', 2, 1);
      pushBuilding(86, 8, 13, 10, 'residential', 'rect', 1, 0);
      pushBuilding(86, -12, 13, 10, 'residential', 'rect', 1, 0);
      break;
    }

    case 'quarry': {
      // Concentric stepped quarry benches + stone-cutting yard + haul track
      const qLabel = `${site.specialty} Quarry`;
      pushParcel(-22, 12, 152, 114, 'quarry-pit', 0, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(-26, 14, 106, 76, 'quarry-pit', 1, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(-30, 16, 60, 42, 'quarry-pit', 2, false, 0, qLabel, 'stone', 'Quarry');
      pushParcel(82, -10, 82, 68, 'industrial-yard', 0, true, 0, 'Cutting Yard', 'stone', 'Quarry');
      pushLane([toWorld(35, -10, cosA, sinA), toWorld(R * 0.88, -10, cosA, sinA)], 4.2, 10);
      pushBuilding(72, 6, 24, 13, 'workshop', 'rect', 2, 1);
      pushBuilding(74, -20, 18, 12, 'warehouse', 'rect', 2, 2);
      pushBuilding(102, -6, 13, 10, 'residential', 'rect', 1, 0);
      break;
    }

    case 'saltworks': {
      // Geometric grid of rectangular brine evaporation pans + feeder canals + salt storehouse
      const cols = 4;
      const rows = 3;
      const panW = 46;
      const panH = 34;
      const panLabel = site.siteContext.onCoast ? 'Sea Salt Pans' : 'Brine Salt Pans';
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lx = -96 + c * (panW + 6);
          const ly = -44 + r * (panH + 6);
          pushParcel(lx, ly, panW, panH, 'salt-pan', (r + c) % 4, false, 0, panLabel, 'salt', 'Saltworks');
        }
      }
      pushWaterLine(
        [toWorld(-130, -24, cosA, sinA), toWorld(120, -24, cosA, sinA)],
        'canal',
        4.0,
        10,
      );
      pushWaterLine(
        [toWorld(-130, 16, cosA, sinA), toWorld(120, 16, cosA, sinA)],
        'canal',
        4.0,
        10,
      );
      pushParcel(112, 0, 56, 68, 'industrial-yard', 0, true, 0, 'Salt Yard', 'salt', 'Saltworks');
      pushBuilding(110, 14, 24, 14, 'warehouse', 'rect', 2, 0);
      pushBuilding(110, -14, 18, 12, 'kiln', 'rect', 2, 2);
      break;
    }

    case 'logging-camp': {
      const isCharcoal = site.specialty.toLowerCase().includes('charcoal');
      pushParcel(0, 0, 118, 76, 'industrial-yard', 1, true, 0, isCharcoal ? 'Charcoal Yard' : 'Timber Yard', 'timber', siteTypeLabel);
      pushLane([toWorld(-R * 0.8, 0, cosA, sinA), toWorld(R * 0.8, 0, cosA, sinA)], 3.8, 11);
      // Surrounding managed woodland & circular charcoal clamps
      for (let i = 0; i < 10; i++) {
        const ta = (i / 10) * Math.PI * 2 + 0.15;
        const dist = R * (0.58 + (i % 2) * 0.16);
        const [wx, wy] = toWorld(Math.cos(ta) * dist, Math.sin(ta) * dist * 0.78, cosA, sinA);
        pushGround(regularPoly(8, rng.range(16, 24), ta, wx, wy), 'canopy-zone', 3, 10);
      }
      if (!isCharcoal) {
        pushBuilding(-24, 8, 28, 13, 'sawmill', 'rect', 2, 1);
      } else {
        pushBuilding(-24, 8, 14, 14, 'kiln', 'round', 2, 3);
      }
      pushBuilding(16, 12, 22, 12, 'warehouse', 'rect', 2, 2);
      pushBuilding(24, -14, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(4, -16, 12, 12, 'kiln', 'round', 1, 3);
      pushBuilding(-26, -16, 16, 11, 'residential', 'rect', 1, 0);
      break;
    }

    case 'watermill': {
      // Millrace diversion + millpond + wheelhouse straddling the leat + adjacent yard/meadow
      pushWaterLine(
        [
          toWorld(-R * 0.85, -8, cosA, sinA),
          toWorld(-36, 12, cosA, sinA),
          toWorld(36, 12, cosA, sinA),
          toWorld(R * 0.85, -8, cosA, sinA),
        ],
        'canal',
        7.5,
        10,
      );
      const [mpx, mpy] = toWorld(-58, 14, cosA, sinA);
      pushWaterArea(regularPoly(12, 22, ang, mpx, mpy), 'pond', 10);
      pushParcel(10, -24, 72, 48, 'industrial-yard', 0, true, 0, 'Mill Yard', primaryGood, siteTypeLabel);
      pushParcel(10, 62, 124, 56, 'pasture', 1, true, 0, 'Mill Meadow', 'livestock', 'Water-meadow');
      pushLane([toWorld(-30, -28, cosA, sinA), toWorld(R * 0.82, -28, cosA, sinA)], 3.5, 11);
      pushBuilding(0, 4, 24, 15, siteTypeLabel === 'Sawmill' ? 'sawmill' : 'mill', 'l', 3, 1);
      pushBuilding(28, -22, 18, 12, siteTypeLabel === 'Watermill' ? 'granary' : 'barn', 'rect', 2, 2);
      pushBuilding(-12, -24, 15, 11, 'residential', 'rect', 2, 0);
      break;
    }

    case 'windmill': {
      // Flanking grain strips + circular mound + tower/post windmill + miller's cottage & granary
      const millCrop = resolveParcelProduce('field', site.regime, site.style, biome, tempC, precip, 0.25);
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        pushParcel(i * 48, 66, 40, 88, 'field', (i + 3) % 4, false, 0, millCrop.label, 'grain', millCrop.form);
        pushParcel(i * 48, -66, 40, 88, 'field', (i + 4) % 4, false, 0, millCrop.label, 'grain', millCrop.form);
      }
      const [mx, my] = toWorld(0, 0, cosA, sinA);
      pushGround(regularPoly(12, 24, ang, mx, my), 'terrace', 1, 10, 'Mill Mound', 'grain', 'Windmill');
      pushLane([toWorld(0, -18, cosA, sinA), toWorld(R * 0.78, -18, cosA, sinA)], 3.4, 11);
      pushBuilding(0, 0, 17, 17, 'mill', 'oct', 3, 2);
      pushBuilding(36, -12, 16, 11, 'residential', 'rect', 2, 0);
      pushBuilding(38, 10, 20, 12, 'granary', 'rect', 2, 1);
      break;
    }

    case 'smelter': {
      pushParcel(0, 0, 126, 86, 'industrial-yard', 2, true, 0, 'Foundry Yard', 'metalware', 'Smelter');
      pushLane([toWorld(-R * 0.8, -24, cosA, sinA), toWorld(R * 0.8, -24, cosA, sinA)], 4.0, 11);
      pushBuilding(-26, 12, 26, 18, 'smelter', 'u', 3, 3);
      pushBuilding(16, 14, 22, 14, 'smithy', 'rect', 2, 2);
      pushBuilding(-24, -18, 22, 12, 'warehouse', 'rect', 2, 1);
      pushBuilding(22, -16, 14, 14, 'kiln', 'round', 2, 3);
      pushBuilding(44, -16, 14, 14, 'kiln', 'round', 2, 3);
      break;
    }

    case 'kiln-works': {
      pushParcel(-68, 8, 88, 72, 'quarry-pit', 1, false, 0, 'Clay Pit', primaryGood, siteTypeLabel);
      pushParcel(34, 0, 114, 84, 'industrial-yard', 0, true, 0, 'Kiln Yard', primaryGood, siteTypeLabel);
      pushLane([toWorld(-10, -34, cosA, sinA), toWorld(R * 0.82, -34, cosA, sinA)], 3.8, 11);
      // Updraft bottle kilns or climbing dragon kiln
      if (site.style === 'east-asian') {
        pushBuilding(16, 16, 46, 12, 'kiln', 'rect', 3, 3);
      } else {
        pushBuilding(8, 16, 15, 15, 'kiln', 'round', 3, 3);
        pushBuilding(32, 16, 15, 15, 'kiln', 'round', 3, 3);
        pushBuilding(56, 16, 15, 15, 'kiln', 'round', 2, 3);
      }
      pushBuilding(26, -14, 34, 13, 'workshop', 'rect', 2, 1);
      pushBuilding(64, -12, 18, 12, 'warehouse', 'rect', 1, 2);
      break;
    }

    case 'brewery-winery': {
      const spLower = site.specialty.toLowerCase();
      if (spLower.includes('wine')) {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Wine Vineyard', 'wine', 'Vineyard');
        pushParcel(76, 46, 98, 74, 'orchard', 0, true, 0, 'Wine Vineyard', 'wine', 'Vineyard');
      } else if (spLower.includes('cider')) {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Apple Orchard', 'cider', 'Orchard');
        pushParcel(76, 46, 98, 74, 'orchard', 0, true, 0, 'Apple Orchard', 'cider', 'Orchard');
      } else {
        pushParcel(-76, 46, 98, 74, 'orchard', 1, true, 0, 'Hop Yard', 'spirits', 'Hop yard');
        pushParcel(76, 46, 98, 74, 'field', 0, true, 0, 'Barley', 'grain', 'Open-field strip');
      }
      pushParcel(0, -18, 88, 56, 'industrial-yard', 0, true, 0, 'Brewhouse Court', primaryGood, siteTypeLabel);
      pushLane([toWorld(-R * 0.78, -42, cosA, sinA), toWorld(R * 0.78, -42, cosA, sinA)], 3.8, 11);
      pushBuilding(-16, -14, 28, 16, 'brewery', 'l', 3, 1);
      pushBuilding(20, -12, 24, 14, 'warehouse', 'rect', 2, 2);
      pushBuilding(0, -34, 16, 11, 'residential', 'rect', 2, 0);
      break;
    }

    case 'tannery-dyeworks': {
      // Riverfront channel + vat rows + beam-house & slatted drying loft
      pushWaterLine(
        [toWorld(-R * 0.82, 26, cosA, sinA), toWorld(R * 0.82, 26, cosA, sinA)],
        'canal',
        6.5,
        10,
      );
      pushParcel(0, -16, 118, 68, 'industrial-yard', 1, true, 0, siteTypeLabel === 'Dyeworks' ? 'Dye Yard' : 'Tanning Yard', primaryGood, siteTypeLabel);
      // Rows of sunken lime/bark soaking vats
      for (let i = -2; i <= 2; i++) {
        const [vx, vy] = toWorld(i * 18, 6, cosA, sinA);
        pushWaterArea(rectPoly(12, 9, ang, vx, vy), 'pond', 11);
      }
      pushLane([toWorld(-R * 0.75, -48, cosA, sinA), toWorld(R * 0.75, -48, cosA, sinA)], 3.6, 11);
      pushBuilding(-22, -24, 28, 14, 'tannery', 'rect', 2, 2);
      pushBuilding(18, -22, 26, 14, 'tannery', 'l', 3, 1);
      pushBuilding(44, -24, 14, 11, 'warehouse', 'rect', 1, 0);
      break;
    }
  }
  const boundsPart = ruralSiteGeometryBounds(args, pushGroundPart);
  const { buildings, groundAreas, labels, streets, styleIdx, walls, waterAreas, waterLines } = pushGroundPart;
  const { bounds } = boundsPart;
  return {
    version: 1,
    siteId: site.id,
    style: site.style,
    styleIndex: styleIdx,
    boundsMeters: bounds,
    groundAreas,
    waterAreas,
    waterLines,
    streets,
    walls,
    buildings,
    labels,
  };
}
