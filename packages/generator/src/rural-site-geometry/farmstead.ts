import {
  bisectConvexPoly,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  sliceConvexPolyIntoStrips,
} from '../city/cadastral-fields.js';
import { regularPoly } from '../city/geom-helpers.js';
import type { RuralSiteGeometryBuildEstateVoronoi } from './build-estate-voronoi.js';
import { toWorld } from './fence-material-for-style.js';
import type { RuralSiteGeometryPushGround } from './push-ground.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';
import type { CityGroundKind } from '@fantasy-maps/core';

/** Part of `synthesizeRuralSiteGeometry`: the case farmstead */
export function ruralSiteGeometryFarmstead(
  args: SynthesizeRuralSiteGeometryArgs, pushGroundPart: RuralSiteGeometryPushGround,
  buildEstateVoronoiPart: RuralSiteGeometryBuildEstateVoronoi,
): void {
  const { site } = args;
  const { R, ang, biome, cosA, precip, pushEnclosure, pushGround, pushLane, rng, sinA, tempC } = pushGroundPart;
  const { buildEstateVoronoi, primaryGood, pushBuilding, pushParcel } = buildEstateVoronoiPart;
  const laneA = toWorld(-R * 1.15, 0, cosA, sinA);
  const laneB = toWorld(R * 1.15, 0, cosA, sinA);
  pushLane([laneA, laneB], 3.4, 11);
  const cells = buildEstateVoronoi(42, R * 1.08, laneA, laneB);
  cells.forEach((poly, idx) => {
    const stats = polygonStats(poly);
    const cellAng = ang + (idx % 2 === 0 ? Math.PI * 0.5 : 0) + rng.range(-0.18, 0.18);
    if (site.regime === 'rice-paddy') {
      const basins = bisectConvexPoly(poly, 2, 2.2, rng);
      basins.forEach((b, bi) => {
        const p = resolveParcelProduce('paddy', site.regime, site.style, biome, tempC, precip, rng.next());
        pushGround(b, 'paddy', (idx + bi) % 4, 9, p.label, p.good);
      });
    } else if (site.regime === 'chinampa-beds') {
      const beds = sliceConvexPolyIntoStrips(poly, ang, 3, 5.0);
      beds.forEach((b, bi) => {
        const k: CityGroundKind = bi % 2 === 0 ? 'paddy' : 'field';
        const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
        pushGround(b, k, (idx + bi) % 4, 9, p.label, p.good);
      });
    } else if (site.regime === 'hillside-terrace') {
      const bands = sliceConvexPolyIntoStrips(poly, ang, 3, 2.6);
      bands.forEach((b, bi) => {
        const p = resolveParcelProduce('terrace', site.regime, site.style, biome, tempC, precip, rng.next());
        pushGround(b, 'terrace', (idx + bi) % 4, 9, p.label, p.good);
        pushEnclosure(b, 1.2, 12);
      });
    } else if (site.regime === 'bocage-paddocks') {
      const k: CityGroundKind = idx % 3 === 0 ? 'pasture' : 'field';
      const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
      pushGround(poly, k, idx % 4, 9, p.label, p.good);
      pushEnclosure(poly, 1.3, 12);
    } else if (site.regime === 'agroforestry-milpa') {
      const k: CityGroundKind = idx % 4 === 0 ? 'orchard' : 'field';
      const p = resolveParcelProduce(k, site.regime, site.style, biome, tempC, precip, rng.next());
      pushGround(poly, k, idx % 4, 9, p.label, p.good);
      const inset = insetConvexPoly(poly, 10);
      if (inset.length >= 3) {
        for (let t = 0; t < 3; t++) {
          const tx = stats.cx + rng.range(-0.32, 0.32) * (stats.maxX - stats.minX);
          const ty = stats.cy + rng.range(-0.32, 0.32) * (stats.maxY - stats.minY);
          if (pointInPoly(tx, ty, inset)) pushGround(regularPoly(7, 7.5, t, tx, ty), 'canopy-zone', 3, 11);
        }
      }
    } else {
      // Organic furlongs sliced into 3-4 abutting ox-plough strips reflecting the farmstead's specialty
      const strips = sliceConvexPolyIntoStrips(poly, cellAng, stats.area > 12_000 ? 4 : 3, 2.0);
      const fallbackProd = resolveParcelProduce('field', site.regime, site.style, biome, tempC, precip, rng.next());
      const useSiteCrop = idx % 3 !== 2;
      const label = useSiteCrop ? site.specialty : fallbackProd.label;
      const good = useSiteCrop ? (primaryGood ?? fallbackProd.good) : fallbackProd.good;
      strips.forEach((s, si) => {
        pushGround(s, 'field', (idx + si) % 4, 9, label, good, fallbackProd.form);
      });
    }
  });
  // Central farmstead compound: yard, farmhouse, great barn, granary/threshing shed
  pushParcel(0, 0, 64, 42, 'industrial-yard', 0, true, 0, 'Farmyard', primaryGood, 'Farmyard');
  pushBuilding(-16, 4, 20, 14, 'residential', 'l', 2, 0);
  pushBuilding(14, 6, 26, 14, 'barn', 'rect', 2, 1);
  pushBuilding(16, -12, 14, 11, 'barn', 'round', 2, 2);
  pushBuilding(-18, -12, 14, 10, 'workshop', 'rect', 1, 3);
}
