import type { PlaceCityLandmarksPartsBaseRadiusM } from './base-radius-m.js';
import { buildLandmarkParts } from './build-landmark-parts.js';
import { computeQuantizedBoundsMeters, resolveInstitutionLabel } from '@fantasy-maps/core';

/** Part of `placeCityLandmarksParts`: `parts`, `minX`, `minY`, `maxX`, `maxY`, `localizedLabel` and what goes with them. */
export function placeCityLandmarksPartsParts(baseRadiusMPart: PlaceCityLandmarksPartsBaseRadiusM) {
  const {
    angle, ctx, item, landmarks, lmSeq, lmSpec, lmStyle, lmStyleIndex, occupancy, pos, radius, railMode, s, streetIndex,
  } = baseRadiusMPart;
  if (item.kind === 'rail-station' && ctx.station?.building) {
    // Reserve the building and its forecourt (circles along each, half its depth across).
    const b = ctx.station.building;
    const ux = Math.cos(angle.now);
    const uy = Math.sin(angle.now);
    const nx = -uy;
    const ny = ux;
    for (const [off, depth] of [[0, b.depthM], [b.depthM / 2 + b.forecourtDepthM / 2, b.forecourtDepthM]] as const) {
      const rr = depth / 2;
      const n = Math.max(1, Math.ceil(b.lengthM / Math.max(rr, 1)));
      for (let k = 0; k <= n; k++) {
        const along = -b.lengthM / 2 + rr + ((b.lengthM - 2 * rr) * k) / n;
        occupancy.insert(pos.now![0] + ux * along + nx * off, pos.now![1] + uy * along + ny * off, rr);
      }
    }
  } else if (item.kind === 'rail-station') {
    occupancy.insert(pos.now![0], pos.now![1], s * 0.4);
  } else {
    occupancy.insert(pos.now![0], pos.now![1], radius);
  }
  const parts = buildLandmarkParts(
    item.kind,
    item.scale,
    ctx,
    pos.now![0],
    pos.now![1],
    angle.now,
    railMode.now,
    streetIndex,
    lmStyle,
    lmSpec,
  );
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const part of parts) {
    const b = computeQuantizedBoundsMeters(part.ring);
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2];
    if (b[3] > maxY) maxY = b[3];
  }
  const localizedLabel = resolveInstitutionLabel(item.kind, lmStyle, item.scale);
  const minZoom = 10;
  landmarks.push({
    id: lmSeq.now++,
    institutionId: item.id,
    wardId: item.wardId,
    kind: item.kind,
    localizedLabel,
    scale: item.scale,
    parts,
    centroid: pos.now!,
    boundsMeters: [minX, minY, maxX, maxY],
    minZoom,
    styleIndex: lmStyleIndex,
  });
}

export type PlaceCityLandmarksPartsParts = ReturnType<typeof placeCityLandmarksPartsParts>;
