import type { LayoutTileSymbolsEmitCenteredText } from './emit-centered-text.js';
import type { LayoutTileSymbolsArgs } from './layout-tile-symbols-args.js';
import {
  type ClassifiedPointSymbol,
  classifyPointSymbol,
  computeIconBox,
  emitPointMarkerQuad,
  type PointSymbolWriteTarget,
  settlementZoomScale,
  tryPlacePointLabel,
} from './point-label-placement.js';

import type { VtLikeFeature } from '../polygon-buffer.js';

function tryEmitCenteredTileLabel(
  f: VtLikeFeature,
  name: string,
  pt: [number, number],
  inTileBounds: boolean,
  tileZoom: number,
  emitCenteredText: LayoutTileSymbolsEmitCenteredText['emitCenteredText'],
): boolean {
  const category = Number(f.tags?.category ?? 1);
  const isRealmTitle = category >= 4.5 && category < 5.5;
  const isProvinceLabel = category >= 5.5 && category < 6.5;
  const isMunicipalityLabel = category >= 6.5 && category < 7.5;
  const isMicroLabel = category >= 19.5 && category < 29.5;
  if (!isRealmTitle && !isProvinceLabel && !isMunicipalityLabel && !isMicroLabel) {
    return false;
  }

  const minZoom =
    f.tags?.minZoom !== undefined
      ? Number(f.tags.minZoom)
      : isMicroLabel
        ? 14
        : isMunicipalityLabel
          ? 6
          : isProvinceLabel
            ? 4
            : 0;
  if (tileZoom < minZoom) return true;
  if (f.tags?.maxZoom !== undefined && tileZoom > Number(f.tags.maxZoom)) return true;

  const priority = Number(f.tags?.priority ?? category);
  if (isRealmTitle) {
    emitCenteredText(pt, inTileBounds, name, 21.0, 3.2, 2.4 * (21.0 / 24), priority, category, 1.0);
  } else if (isProvinceLabel) {
    emitCenteredText(pt, inTileBounds, name.toUpperCase(), 15.5, 2.7, 1.6, priority, category, 0.95);
  } else if (isMunicipalityLabel) {
    emitCenteredText(pt, inTileBounds, name, 12.8, 2.4, 0.35, priority, category, 0.92);
  } else {
    const isWard = category < 20.5;
    emitCenteredText(
      pt,
      inTileBounds,
      isWard ? name.toUpperCase() : name,
      isWard ? 15.5 : 16.5,
      isWard ? 2.8 : 2.9,
      isWard ? 1.8 : 0.35,
      priority,
      category,
      0.95,
    );
  }
  return true;
}

/** Part of `layoutTileSymbols`: lays out centered titles and two-phase point markers + 4-way labels. */
export function layoutTileSymbolsStep2(
  args: LayoutTileSymbolsArgs,
  emitCenteredTextPart: LayoutTileSymbolsEmitCenteredText,
) {
  const { atlas, tileZoom } = args;
  const { atlasBase, atlasPad, collisionTree, emitCenteredText, indices, sorted, vBase, verts } =
    emitCenteredTextPart;

  const pointSpecs: ClassifiedPointSymbol[] = [];
  for (const f of sorted) {
    const name = String(f.tags?.name ?? '');
    if (!name) continue;
    const pt = f.geometry[0] as [number, number] | undefined;
    if (!pt) continue;
    const inTileBounds = pt[0] >= 0 && pt[0] < 4096 && pt[1] >= 0 && pt[1] < 4096;
    if (tryEmitCenteredTileLabel(f, name, pt, inTileBounds, tileZoom, emitCenteredText)) continue;

    const spec = classifyPointSymbol(f, tileZoom);
    if (spec) pointSpecs.push(spec);
  }
  if (pointSpecs.length === 0) return;

  const target: PointSymbolWriteTarget = { verts, indices, vBase: vBase.now };
  const accepted: ClassifiedPointSymbol[] = [];
  const zoomGrow = settlementZoomScale(tileZoom);

  // Pass 1: place point icons before text labels so nearby text never erases a fixed icon.
  for (let i = 0; i < pointSpecs.length; i++) {
    const spec = pointSpecs[i]!;
    const iconBox = computeIconBox(spec.pt, spec.halfIcon, zoomGrow);
    if (!spec.iconMonotonic && collisionTree.collides(iconBox)) continue;
    collisionTree.insert(iconBox);
    emitPointMarkerQuad(target, atlas, spec);
    accepted.push(spec);
  }

  // Pass 2: place 4-way point labels around accepted icons.
  for (let i = 0; i < accepted.length; i++) {
    const spec = accepted[i]!;
    if (!spec.showLabel) continue;
    tryPlacePointLabel(target, atlas, atlasBase, atlasPad, spec, zoomGrow, collisionTree);
  }

  vBase.now = target.vBase;
}

export type LayoutTileSymbolsStep2 = ReturnType<typeof layoutTileSymbolsStep2>;
