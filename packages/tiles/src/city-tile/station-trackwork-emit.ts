import { CITY_LINE_KIND, type RealizedSettlementGeometry } from '@fantasy-maps/core';
import type { VtLikeFeature } from '../polygon-buffer.js';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { clipRunsToTileWithPhase } from './clip-runs-with-phase.js';
import {
  CHECK_RAIL_LINE_KIND,
  FREIGHT_TRACK_LINE_KIND,
  SWITCH_RAILS_LINE_KIND,
  SWITCH_TIMBER_LINE_KIND,
} from './split-at-throat.js';
import { getSettlementTrackwork, type TrackPieceWithDist } from './station-trackwork.js';

/** Projects & clips compiled station trackwork (tracks, switch timbers, check rails) into `railTrackFeats`. */
export function emitStationTrackworkFeatures(
  geom: RealizedSettlementGeometry,
  zoomMax: number,
  tileZ: number,
  originX: number,
  originY: number,
  tileUnitsPerMeter: number,
  lineClipMin: number,
  lineClipMax: number,
  streetStyleIdx: number,
  railTrackFeats: VtLikeFeature[],
): void {
  const tw = getSettlementTrackwork(geom);
  const proj = (pts: ReadonlyArray<Pt2>): Pt2[] =>
    pts.map((p) => [originX + p[0] * tileUnitsPerMeter, originY - p[1] * tileUnitsPerMeter]);

  for (let ti = 0; ti < tw.tracks.length; ti++) {
    const tr = tw.tracks[ti]!;
    if (tr.minZoom > zoomMax) continue;
    const baseKind = tr.freight ? FREIGHT_TRACK_LINE_KIND : CITY_LINE_KIND['rail-spur'];
    const emitPieces = (pieces: ReadonlyArray<TrackPieceWithDist>, kind: number, idOffset: number) => {
      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi]!;
        const clipped = clipRunsToTileWithPhase([proj(piece.pts)], lineClipMin, lineClipMax);
        if (clipped.geometry.length === 0) continue;
        const baseTu = piece.startDistM * tileUnitsPerMeter;
        railTrackFeats.push({
          id: tr.id + idOffset + pi,
          type: 2,
          tags: {
            category: streetStyleIdx,
            scalarA: tr.widthMeters * tileUnitsPerMeter,
            scalarB: kind,
            runStartDists: clipped.runStartDists.map((d) => d + baseTu),
          },
          geometry: clipped.geometry,
        });
      }
    };
    emitPieces(tr.clearRuns, baseKind, 0);
    emitPieces(tr.overlapRuns, SWITCH_RAILS_LINE_KIND, 500_000);
  }

  if (tileZ >= 17) {
    const emitBar = (bars: ReadonlyArray<readonly [Pt2, Pt2]>, widthM: number, kind: number, idBase: number) => {
      for (let bi = 0; bi < bars.length; bi++) {
        const b = bars[bi]!;
        const p0: Pt2 = [originX + b[0][0] * tileUnitsPerMeter, originY - b[0][1] * tileUnitsPerMeter];
        const p1: Pt2 = [originX + b[1][0] * tileUnitsPerMeter, originY - b[1][1] * tileUnitsPerMeter];
        if (
          Math.max(p0[0], p1[0]) < lineClipMin ||
          Math.min(p0[0], p1[0]) > lineClipMax ||
          Math.max(p0[1], p1[1]) < lineClipMin ||
          Math.min(p0[1], p1[1]) > lineClipMax
        ) {
          continue;
        }
        railTrackFeats.push({
          id: idBase + bi,
          type: 2,
          tags: { category: streetStyleIdx, scalarA: widthM * tileUnitsPerMeter, scalarB: kind },
          geometry: [[p0, p1]],
        });
      }
    };
    emitBar(tw.switchTimbers, 0.52, SWITCH_TIMBER_LINE_KIND, 1_800_000);
    emitBar(tw.checkRails, 0.22, CHECK_RAIL_LINE_KIND, 1_900_000);
  }
}
