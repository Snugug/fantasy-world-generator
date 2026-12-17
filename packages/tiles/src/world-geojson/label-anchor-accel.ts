// `setLabelAnchorAccelerator`, `computePolityLabelAnchors`, `provinceLabelAnchors`, `municipalityLabelAnchors`.
import type { WorldState } from '@fantasy-maps/core';

/** Interior label anchors `[lon, lat]` by region id. */
export type LabelAnchors = Map<number, [number, number]>;

/** The Rust/WASM label anchor computations (`labelAnchorsWasm` from `@fantasy-maps/worldgen`). */
export interface LabelAnchorAccelerator {
  polities(state: WorldState): LabelAnchors;
  provinces(state: WorldState): LabelAnchors;
  municipalities(state: WorldState): LabelAnchors;
}

let labelAnchorAccelerator: LabelAnchorAccelerator | null = null;

/** Registers the Rust/WASM label anchors. Every worker that builds labels must register it first. */
export function setLabelAnchorAccelerator(accel: LabelAnchorAccelerator | null): void {
  labelAnchorAccelerator = accel;
}

function accelerator(): LabelAnchorAccelerator {
  if (!labelAnchorAccelerator) {
    throw new Error('label anchors: call setLabelAnchorAccelerator(labelAnchorsWasm) after initWorldgen()');
  }
  return labelAnchorAccelerator;
}

const polityLabelAnchorsCache = new WeakMap<WorldState, LabelAnchors>();

/** The interior country-label anchor of each polity with land, matching rendered country labels. */
export function computePolityLabelAnchors(state: WorldState): LabelAnchors {
  let anchors = polityLabelAnchorsCache.get(state);
  if (!anchors) {
    anchors = state.polities.length === 0 ? new Map() : accelerator().polities(state);
    polityLabelAnchorsCache.set(state, anchors);
  }
  return anchors;
}

/** The interior label anchor of each province, clear of its realm label and towns. */
export function provinceLabelAnchors(state: WorldState): LabelAnchors {
  return accelerator().provinces(state);
}

/** The interior label anchor of each municipality, clear of its towns. */
export function municipalityLabelAnchors(state: WorldState): LabelAnchors {
  return accelerator().municipalities(state);
}

/** Label properties shared by every label of one kind of region. */
export interface RegionLabelStyle {
  category: number;
  priority: number;
  minZoom: number;
}

/** A point label at the anchor of each of `regions` that has one, with feature id `idBase + id`. */
export function anchoredRegionLabels(
  regions: ReadonlyArray<{ id: number; name: string }>,
  anchors: LabelAnchors,
  idBase: number,
  style: RegionLabelStyle,
): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  for (const r of regions) {
    const coords = anchors.get(r.id);
    if (!coords) continue;
    out.push({
      type: 'Feature',
      id: idBase + r.id,
      properties: { name: r.name, ...style },
      geometry: { type: 'Point', coordinates: coords },
    });
  }
  return out;
}
