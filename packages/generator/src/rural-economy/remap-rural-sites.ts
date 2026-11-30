// `remapRuralSites`.
import { haversineMeters } from '../det-geo.js';
import { detAtan2, detCos, detSin } from '../det-math.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Remaps `state.ruralSites` lon/lat, `orientationRad`, and `state.ruralRoutes` during world rescale/rotation.
 */
export function remapRuralSites(
  state: WorldState,
  remapPoint: (lon: number, lat: number) => [number, number],
  quarterTurnsCw: 0 | 1 | 2 | 3,
): void {
  const sites = state.ruralSites;
  if (sites && sites.length > 0) {
    const rotDelta = -quarterTurnsCw * (Math.PI * 0.5);
    for (const site of sites) {
      const [lon, lat] = remapPoint(site.lon, site.lat);
      site.lon = lon;
      site.lat = lat;
      if (quarterTurnsCw !== 0) {
        site.orientationRad = detAtan2(detSin(site.orientationRad + rotDelta), detCos(site.orientationRad + rotDelta));
      }
    }
  }
  const ruralRoutes = state.ruralRoutes;
  if (ruralRoutes && ruralRoutes.length > 0) {
    const R = state.meta.planetRadiusMeters;
    for (const r of ruralRoutes) {
      const coords = r.coordinates;
      let lengthM = 0;
      for (let i = 0; i + 1 < coords.length; i += 2) {
        const [lon, lat] = remapPoint(coords[i]!, coords[i + 1]!);
        coords[i] = lon;
        coords[i + 1] = lat;
        if (i >= 2) {
          lengthM += haversineMeters(coords[i - 2]!, coords[i - 1]!, lon, lat, R);
        }
      }
      r.lengthMeters = lengthM;
    }
  }
}
