import {
  getBuildingBboxes,
  type HitBuildingDetails,
  type HitLandmarkDetails,
  type HitWardDetails,
  type IndexedEntity,
} from './get-building-bboxes.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  type CityGroundKind,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  pointInQuantizedRing,
  type Settlement,
  type RealizedSettlementGeometry,
  type TradeGood,
} from '@fantasy-maps/core';

export interface SettlementDetailHits {
  hitWard: { now: HitWardDetails | null };
  hitLandmark: { now: HitLandmarkDetails | null };
  hitBuilding: { now: HitBuildingDetails | null };
  hitPeriUrbanKind: { now: CityGroundKind | null };
  hitPeriUrbanLabel: { now: string | null };
  hitPeriUrbanForm: { now: string | null };
  hitPeriUrbanGood: { now: TradeGood | null };
}

function findHitLandmark(geom: RealizedSettlementGeometry, dxM: number, dyM: number): HitLandmarkDetails | null {
  for (let li = 0; li < geom.landmarks.length; li++) {
    const lm = geom.landmarks[li]!;
    const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
    if (dxM < lMinX || dxM > lMaxX || dyM < lMinY || dyM > lMaxY) continue;
    for (let pi = 0; pi < lm.parts.length; pi++) {
      const part = lm.parts[pi]!;
      if (pointInQuantizedPolygon(dxM, dyM, part.ring, part.holes)) {
        return {
          institutionId: lm.institutionId,
          kind: lm.kind,
          localizedLabel: lm.localizedLabel,
          scale: lm.scale,
          ...(lm.ruined ? { ruined: true } : {}),
        };
      }
    }
  }
  return null;
}

function findHitBuilding(geom: RealizedSettlementGeometry, dxM: number, dyM: number): HitBuildingDetails | null {
  const bboxes = getBuildingBboxes(geom);
  for (let bi = 0; bi < geom.buildings.length; bi++) {
    const base = bi * 4;
    if (
      dxM < bboxes[base]! ||
      dxM > bboxes[base + 2]! ||
      dyM < bboxes[base + 1]! ||
      dyM > bboxes[base + 3]!
    ) {
      continue;
    }
    const b = geom.buildings[bi]!;
    if (pointInQuantizedPolygon(dxM, dyM, b.ring, b.holes)) {
      return {
        id: b.id,
        kind: b.kind,
        wardId: b.wardId,
        heightClass: b.heightClass,
      };
    }
  }
  return null;
}

function findHitWard(cand: Settlement, geom: RealizedSettlementGeometry, dxM: number, dyM: number): HitWardDetails | null {
  for (let wi = 0; wi < geom.wards.length; wi++) {
    const w = geom.wards[wi]!;
    if (pointInQuantizedRing(dxM, dyM, w.ring)) {
      const rawWard = cand.wards.find((sw) => sw.id === w.wardId);
      return {
        id: w.wardId,
        name: w.name,
        landUse: w.landUse,
        wealth: w.wealth,
        density: w.density,
        ...(rawWard?.cultureTag ? { cultureTag: rawWard.cultureTag } : {}),
        ...(rawWard?.cultureId !== undefined ? { cultureId: rawWard.cultureId } : {}),
      };
    }
  }
  return null;
}

function hitTestPeriUrban(
  periUrban: NonNullable<RealizedSettlementGeometry['periUrban']>,
  dxM: number,
  dyM: number,
  out: SettlementDetailHits,
): void {
  for (const pb of periUrban.buildings) {
    if (pointInQuantizedPolygon(dxM, dyM, pb.ring, pb.holes)) {
      out.hitBuilding.now = {
        id: pb.id,
        kind: pb.kind,
        wardId: pb.wardId,
        heightClass: pb.heightClass,
      };
      break;
    }
  }
  for (let gi = periUrban.groundAreas.length - 1; gi >= 0; gi--) {
    const pg = periUrban.groundAreas[gi]!;
    if (pg.kind === 'canopy-zone') continue;
    if (pointInQuantizedPolygon(dxM, dyM, pg.ring, pg.holes)) {
      out.hitPeriUrbanKind.now = pg.kind;
      out.hitPeriUrbanLabel.now = pg.detailLabel ?? null;
      out.hitPeriUrbanForm.now = pg.parcelForm ?? null;
      out.hitPeriUrbanGood.now = pg.produceGood ?? null;
      break;
    }
  }
}

function isWithinSettlementBounds(geom: RealizedSettlementGeometry, dxM: number, dyM: number): boolean {
  let [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
  if (geom.periUrban) {
    const pb = geom.periUrban.boundsMeters;
    if (pb[0] < bMinX) bMinX = pb[0];
    if (pb[1] < bMinY) bMinY = pb[1];
    if (pb[2] > bMaxX) bMaxX = pb[2];
    if (pb[3] > bMaxY) bMaxY = pb[3];
  }
  return dxM >= bMinX && dxM <= bMaxX && dyM >= bMinY && dyM <= bMaxY;
}

export function hitTestSettlementDetails(
  self: SpatialQueryEngine,
  sHits: ReadonlyArray<IndexedEntity<Settlement>>,
  lon: number,
  lat: number,
  radiusM: number,
  bestSettlement: { now: Settlement | null },
  out: SettlementDetailHits,
): void {
  const ordered = bestSettlement.now
    ? [bestSettlement.now, ...sHits.map((i) => i.entity).filter((s) => s.id !== bestSettlement.now!.id)]
    : sHits
        .map((i) => i.entity)
        .sort((a, b) => (a.lon - lon) ** 2 + (a.lat - lat) ** 2 - ((b.lon - lon) ** 2 + (b.lat - lat) ** 2));

  for (const cand of ordered) {
    const geom = cand.realizedGeometry ?? self.resolveSettlementGeometry?.(self.state, cand) ?? null;
    if (!geom) continue;
    const [dxM, dyM] = lonLatToLocalMeters(cand.lon, cand.lat, lon, lat, radiusM);
    if (!isWithinSettlementBounds(geom, dxM, dyM)) continue;

    out.hitLandmark.now = findHitLandmark(geom, dxM, dyM);
    if (!out.hitLandmark.now) {
      out.hitBuilding.now = findHitBuilding(geom, dxM, dyM);
    }
    out.hitWard.now = findHitWard(cand, geom, dxM, dyM);

    if (!out.hitLandmark.now && !out.hitBuilding.now && geom.periUrban) {
      hitTestPeriUrban(geom.periUrban, dxM, dyM, out);
    }

    if (out.hitLandmark.now || out.hitBuilding.now || out.hitWard.now || out.hitPeriUrbanKind.now) {
      bestSettlement.now = cand;
      break;
    }
  }
}
