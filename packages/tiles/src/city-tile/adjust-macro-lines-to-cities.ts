import type { VtLikeFeature } from '../polygon-buffer.js';
import { CLIP_MAX, CLIP_MIN, type Pt2 } from './clip-polygon-to-rect.js';
import type { IndexedMacroLineFeature } from './clip-polyline-outside-convex.js';
import { clipPolylineToRect } from './clip-polyline-to-rect.js';
import { emitClippedMacroRuns } from './clip-runs-with-phase.js';
import { cutRunsAtStations, handOffRoadsAtCities } from './cut-roads-at-cities.js';
import { deflectRunsToCityHubs } from './deflect-runs-to-city-hubs.js';
import type { MacroLineAdjustment } from './macro-line-adjustment.js';
import { pushStationServicePieces } from './push-station-service-pieces.js';
import { tagWarpedRailBridges } from './tag-warped-rail-bridges.js';
import { SINGLE_TRACK_RAIL_SCALAR_B } from '../world-geojson/group-rings-into-polygons.js';

/**
 * A teleportation hub's sigil ring (cat > 7.5, id = 200_000 + settlement.id): at z >= 7 the ~15km
 * macro ring is suppressed in ALL tiles (even adjacent ocean tiles!) and a crisp physical 68m arcane
 * ring is drawn centered right at teleportHubMeters.
 */
function pushTeleportSigilRing(adj: MacroLineAdjustment, f: IndexedMacroLineFeature): void {
  const sid = f.id - 200_000;
  const city = adj.activeById.get(sid);
  if (!(city && city.hasHub)) return;
  const cx = city.originX + city.hubShiftX;
  const cy = city.originY + city.hubShiftY;
  const sigilR = 68 * city.scale;
  const ring: Pt2[] = [];
  const segs = 28;
  for (let k = 0; k <= segs; k++) {
    const theta = (k / segs) * Math.PI * 2;
    ring.push([cx + Math.cos(theta) * sigilR, cy + Math.sin(theta) * sigilR]);
  }
  const clipped = clipPolylineToRect(ring, CLIP_MIN, CLIP_MIN, CLIP_MAX, CLIP_MAX);
  if (clipped.length > 0) {
    adj.out.push({ id: f.id, type: 2, tags: f.tags, geometry: clipped });
  }
}

/** Whether any chunk of the feature comes within the tile or an active city's influence. */
function touchesActiveZone(adj: MacroLineAdjustment, chunks: IndexedMacroLineFeature['chunks']): boolean {
  for (let b = 0; b < chunks.length; b += 4) {
    if (
      chunks[b + 2]! >= adj.keepMinNx &&
      chunks[b]! <= adj.keepMaxNx &&
      chunks[b + 3]! >= adj.keepMinNy &&
      chunks[b + 1]! <= adj.keepMaxNy
    ) {
      return true;
    }
  }
  return false;
}

/** The feature's vertices in tile space, from its precomputed Mercator coordinates. */
function projectFeatureIntoTile(adj: MacroLineAdjustment, f: IndexedMacroLineFeature): Pt2[] {
  const { coord, tileScale } = adj;
  const nPts = f.coords.length;
  const merc = f.mercator;
  const projected: Pt2[] = new Array(nPts);
  for (let i = 0; i < nPts; i++) {
    projected[i] = [
      (merc[i * 2]! * tileScale - coord.x) * 4096,
      (merc[i * 2 + 1]! * tileScale - coord.y) * 4096,
    ];
  }
  return projected;
}

/**
 * Clips a feature's final runs cleanly to the width-aware tile buffer [clipMin, clipMax] with
 * continuous phase and adds them to the tile. For post-warp open `rails` inside city influence,
 * river/estuary crossings are split into scalarB = 5 bridge decks.
 */
function emitAdjustedRuns(adj: MacroLineAdjustment, f: IndexedMacroLineFeature, runs: Pt2[][], throughRuns: Pt2[][], isTunnel: boolean): void {
  const { source } = adj;
  const railScalarB = Number(f.tags.scalarB ?? 0);
  const shouldTagRailBridges =
    source === 'rails' &&
    !isTunnel &&
    (railScalarB === 0 || railScalarB === SINGLE_TRACK_RAIL_SCALAR_B) &&
    runs.length > 0;
  const { plainRuns, bridgeRuns } = shouldTagRailBridges
    ? tagWarpedRailBridges(runs, adj.activeCities, adj.state)
    : { plainRuns: runs, bridgeRuns: [] as Pt2[][] };
  emitClippedMacroRuns(
    adj.out,
    f.id,
    f.tags,
    source,
    plainRuns,
    bridgeRuns,
    throughRuns,
    adj.clipMin,
    adj.clipMax,
    isTunnel ? undefined : adj.railWrap,
  );
}

/** One feature of the source as the tile's cities leave it: handed off, bent to hubs, cut at stations, clipped. */
function adjustMacroLineFeature(adj: MacroLineAdjustment, f: IndexedMacroLineFeature): void {
  const { activeCities, serviceTags, source } = adj;
  const cat = Number(f.tags.category ?? 0);
  if (source === 'teleportation' && cat > 7.5) {
    pushTeleportSigilRing(adj, f);
    return;
  }

  if (source === 'rail-services' && !serviceTags.has(f.id)) serviceTags.set(f.id, f.tags);
  if (!touchesActiveZone(adj, f.chunks)) return;

  let runs: Pt2[][] = [projectFeatureIntoTile(adj, f)];
  /** Running track between a station's throat ends, drawn to be faded out (throatBetween). */
  const throughRuns: Pt2[][] = [];
  const isTunnel = Number(f.tags.tunnel ?? 0) === 1;

  const isWaterRoute = source === 'routes' && cat > 3.5;
  const routeScalarB = source === 'routes' ? Number(f.tags.scalarB ?? 0) : 0;
  const isBridgeOrFerrySpan = source === 'routes' && cat <= 3.5 && (routeScalarB === 3 || routeScalarB === 4);

  if (isWaterRoute || isBridgeOrFerrySpan) {
    // Sea/river routes and world bridge/ferry spans (`scalarB === 3 | 4`) are NEVER deflected
    // onto dry land or sliced mid-river by city clip perimeters!
  } else if (source === 'routes' && cat <= 3.5) {
    runs = handOffRoadsAtCities(runs, activeCities);
  } else {
    runs = deflectRunsToCityHubs(adj, f, runs, throughRuns, isTunnel);
  }
  if (source === 'routes') runs = cutRunsAtStations(runs, activeCities);
  emitAdjustedRuns(adj, f, runs, throughRuns, isTunnel);
  if (source === 'rail-services' && !serviceTags.has(f.id)) serviceTags.set(f.id, f.tags);
}

/**
 * The tile's features of one macro transit source, adjusted to its cities: every overlapping
 * feature in turn and, for rail services, their pieces along each station's own tracks.
 */
export function adjustMacroLinesToCities(adj: MacroLineAdjustment, overlappingFeatures: readonly IndexedMacroLineFeature[]): VtLikeFeature[] {
  for (let fi = 0; fi < overlappingFeatures.length; fi++) adjustMacroLineFeature(adj, overlappingFeatures[fi]!);
  if (adj.source === 'rail-services') {
    for (const city of adj.activeCities) {
      if (city.servicePaths) {
        pushStationServicePieces(city, city.servicePaths, city.openEnds, adj.serviceTags, city.stationPathsShown, adj.out, adj.clipMin, adj.clipMax);
      }
    }
  }
  return adj.out;
}
