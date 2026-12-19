// `PointSymbolLayerInput`, `layoutPointSymbolLayers`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import type { SdfGlyphAtlas } from '../sdf-atlas.js';
import {
  type ClassifiedPointSymbol,
  classifyPointSymbol,
  computeIconBox,
  emitPointMarkerQuad,
  type PointSymbolWriteTarget,
  settlementZoomScale,
  tryPlacePointLabel,
} from './point-label-placement.js';
import type { BBoxItem, SymbolGpuBuffers } from './symbol-gpu-buffers.js';
import { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

export interface PointSymbolLayerInput {
  name: string;
  features: ReadonlyArray<VtLikeFeature>;
}

interface TaggedPointSymbol {
  layerIndex: number;
  spec: ClassifiedPointSymbol;
}

function collectPointSymbolBuckets(
  layers: ReadonlyArray<PointSymbolLayerInput>,
  tileZoom: number,
): {
  monotonicItems: TaggedPointSymbol[];
  primaryDynamic: TaggedPointSymbol[];
  secondaryDynamicByLayer: TaggedPointSymbol[][];
} {
  const monotonicItems: TaggedPointSymbol[] = [];
  const primaryDynamic: TaggedPointSymbol[] = [];
  const secondaryDynamicByLayer: TaggedPointSymbol[][] = layers.map(() => []);

  for (let li = 0; li < layers.length; li++) {
    const feats = layers[li]!.features;
    for (let fi = 0; fi < feats.length; fi++) {
      const spec = classifyPointSymbol(feats[fi]!, tileZoom);
      if (!spec) continue;
      const item: TaggedPointSymbol = { layerIndex: li, spec };
      if (spec.iconMonotonic) {
        monotonicItems.push(item);
      } else if (spec.iconTier <= 1) {
        primaryDynamic.push(item);
      } else {
        secondaryDynamicByLayer[li]!.push(item);
      }
    }
  }
  return { monotonicItems, primaryDynamic, secondaryDynamicByLayer };
}

function placePrimaryDynamicIcons(
  primaryDynamic: TaggedPointSymbol[],
  targets: PointSymbolWriteTarget[],
  atlas: SdfGlyphAtlas,
  zoomGrow: number,
  fullTree: BoxCollisionIndex,
  primaryTree: BoxCollisionIndex,
): TaggedPointSymbol[] {
  primaryDynamic.sort((a, b) => {
    if (a.spec.iconTier !== b.spec.iconTier) return a.spec.iconTier - b.spec.iconTier;
    if (a.spec.tierSubOrder !== b.spec.tierSubOrder) return a.spec.tierSubOrder - b.spec.tierSubOrder;
    return b.spec.priority - a.spec.priority;
  });
  const accepted: TaggedPointSymbol[] = [];
  for (let i = 0; i < primaryDynamic.length; i++) {
    const item = primaryDynamic[i]!;
    const iconBox = computeIconBox(item.spec.pt, item.spec.halfIcon, zoomGrow);
    if (fullTree.collides(iconBox)) continue;
    fullTree.insert(iconBox);
    primaryTree.insert(iconBox);
    emitPointMarkerQuad(targets[item.layerIndex]!, atlas, item.spec);
    accepted.push(item);
  }
  return accepted;
}

function placeSecondaryDynamicLayers(
  secondaryDynamicByLayer: TaggedPointSymbol[][],
  targets: PointSymbolWriteTarget[],
  atlas: SdfGlyphAtlas,
  atlasBase: number,
  atlasPad: number,
  zoomGrow: number,
  fullTree: BoxCollisionIndex,
): void {
  for (let li = 0; li < secondaryDynamicByLayer.length; li++) {
    const items = secondaryDynamicByLayer[li]!;
    if (items.length === 0) continue;
    items.sort((a, b) => b.spec.priority - a.spec.priority);
    const target = targets[li]!;
    const accepted: ClassifiedPointSymbol[] = [];
    for (let i = 0; i < items.length; i++) {
      const spec = items[i]!.spec;
      const iconBox = computeIconBox(spec.pt, spec.halfIcon, zoomGrow);
      if (fullTree.collides(iconBox)) continue;
      fullTree.insert(iconBox);
      emitPointMarkerQuad(target, atlas, spec);
      accepted.push(spec);
    }
    for (let i = 0; i < accepted.length; i++) {
      const spec = accepted[i]!;
      if (!spec.showLabel) continue;
      tryPlacePointLabel(target, atlas, atlasBase, atlasPad, spec, zoomGrow, fullTree);
    }
  }
}

/**
 * Lays out multiple point-symbol layers (`city-labels`, `volcanoes`, `natural-landmarks`,
 * `mines-quarries`, `rural-sites`) using a two-phase cartographic strategy:
 *
 * - **When features carry `iconMonotonic: 1`** (pre-solved globally by `applyMonotonicIconZooms`):
 *   1. **Pass 1 (All Visible Icons):** Every icon with `appearZoom <= tileZoom` is unconditionally
 *      emitted and reserved in `fullTree` (and primary icons also in `primaryTree`). No icon can
 *      ever pop out due to text labels or newly-entering neighbors.
 *   2. **Pass 2 (All 4-Way Labels):** Labels are placed in strict layer + priority order
 *      (`city-labels -> volcanoes -> natural-landmarks -> mines-quarries -> rural-sites`),
 *      trying `above -> below -> right -> left`. Primary labels prefer unobstructed sides in
 *      `fullTree` and fall back to `primaryTree` so dense secondary icons (forests/farms) never
 *      suppress a city or volcano name while primary icons/labels stay strictly collision-free.
 * - **Fallback (standalone calls without pre-solved `iconMonotonic`):**
 *   Places primary icons (`city-labels` + `volcanoes`), then primary 4-way labels, then
 *   secondary layers (icons before 4-way labels per layer).
 */
export function layoutPointSymbolLayers(
  layers: ReadonlyArray<PointSymbolLayerInput>,
  atlas: SdfGlyphAtlas,
  tileZoom: number = 6,
  sharedCollisionTree?: BoxCollisionIndex,
): Record<string, SymbolGpuBuffers> {
  const fullTree = sharedCollisionTree ?? new BoxCollisionIndex();
  const primaryTree = new BoxCollisionIndex();
  const atlasBase = atlas.baseFontSize ?? 24;
  const atlasPad = atlas.buffer ?? (atlasBase >= 48 ? 12 : atlasBase >= 36 ? 4 : 3);
  const zoomGrow = settlementZoomScale(tileZoom);

  const targets: PointSymbolWriteTarget[] = layers.map(() => ({ verts: [], indices: [], vBase: 0 }));
  const { monotonicItems, primaryDynamic, secondaryDynamicByLayer } = collectPointSymbolBuckets(layers, tileZoom);

  // Pass 1 (Monotonic icons): unconditionally emit and reserve all globally-scheduled icons.
  for (let i = 0; i < monotonicItems.length; i++) {
    const item = monotonicItems[i]!;
    const iconBox = computeIconBox(item.spec.pt, item.spec.halfIcon, zoomGrow);
    fullTree.insert(iconBox);
    if (item.spec.iconTier <= 1) primaryTree.insert(iconBox);
    emitPointMarkerQuad(targets[item.layerIndex]!, atlas, item.spec);
  }

  // Pass 1 (Dynamic fallback for primary items without monotonic pre-solve).
  const acceptedPrimaryDynamic = placePrimaryDynamicIcons(
    primaryDynamic, targets, atlas, zoomGrow, fullTree, primaryTree,
  );

  // Pass 2 (Labels for monotonic items + dynamic primary items in strict layer + priority order).
  const labelQueue: TaggedPointSymbol[] = [...monotonicItems, ...acceptedPrimaryDynamic];
  labelQueue.sort((a, b) =>
    a.layerIndex !== b.layerIndex ? a.layerIndex - b.layerIndex : b.spec.priority - a.spec.priority,
  );
  for (let i = 0; i < labelQueue.length; i++) {
    const item = labelQueue[i]!;
    if (!item.spec.showLabel) continue;
    tryPlacePointLabel(
      targets[item.layerIndex]!, atlas, atlasBase, atlasPad, item.spec, zoomGrow, fullTree,
      item.spec.iconTier <= 1 ? primaryTree : undefined,
    );
  }

  // Pass 3 (Dynamic fallback for secondary items without monotonic pre-solve).
  placeSecondaryDynamicLayers(secondaryDynamicByLayer, targets, atlas, atlasBase, atlasPad, zoomGrow, fullTree);

  const out: Record<string, SymbolGpuBuffers> = {};
  for (let li = 0; li < layers.length; li++) {
    const t = targets[li]!;
    out[layers[li]!.name] = { vertices: Float32Array.from(t.verts), indices: Uint32Array.from(t.indices) };
  }
  return out;
}
