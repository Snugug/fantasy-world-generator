import { expandBoundsFromBuffer } from './fence-material-for-style.js';
import type { RuralSiteGeometryPushGround } from './push-ground.js';
import type { SynthesizeRuralSiteGeometryArgs } from './synthesize-rural-site-geometry-args.js';

/** Part of `synthesizeRuralSiteGeometry`: `bounds`. */
export function ruralSiteGeometryBounds(args: SynthesizeRuralSiteGeometryArgs, pushGroundPart: RuralSiteGeometryPushGround) {
  const { site } = args;
  const { R, buildings, groundAreas, idBase, labels, streets, walls, waterAreas, waterLines } = pushGroundPart;
  labels.push({
    id: idBase + 900,
    text: site.name,
    xMeters: 0,
    yMeters: -R * 0.34,
    kind: 'landmark',
    minZoom: 14,
    priority: 16,
  });
  const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of groundAreas) expandBoundsFromBuffer(g.ring, 0, bounds);
  for (const wa of waterAreas) expandBoundsFromBuffer(wa.ring, 0, bounds);
  for (const wl of waterLines) expandBoundsFromBuffer(wl.coords, wl.widthMeters, bounds);
  for (const st of streets) expandBoundsFromBuffer(st.coords, st.widthMeters, bounds);
  for (const w of walls) expandBoundsFromBuffer(w.coords, w.thicknessMeters, bounds);
  for (const b of buildings) expandBoundsFromBuffer(b.ring, 0, bounds);
  if (!Number.isFinite(bounds[0])) {
    bounds[0] = -R;
    bounds[1] = -R;
    bounds[2] = R;
    bounds[3] = R;
  }
  return { bounds };
}

export type RuralSiteGeometryBounds = ReturnType<typeof ruralSiteGeometryBounds>;
