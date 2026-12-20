// `capitalMarkerBoxes`.
import type { VtLikeFeature } from '../polygon-buffer.js';
import { classifyPointSymbol, computeIconBox, settlementZoomScale } from './point-label-placement.js';
import type { BBoxItem } from './symbol-gpu-buffers.js';
import { BoxCollisionIndex } from '../spatial-index/bbox-index.js';

/**
 * The collision boxes of the capital stars a tile at `tileZoom` draws from its `city-labels`
 * features, its buffer included so neighbouring tiles agree across their seam.
 */
export function capitalMarkerBoxes(cityFeatures: ReadonlyArray<VtLikeFeature>, tileZoom: number): BoxCollisionIndex {
  const tree = new BoxCollisionIndex();
  const zoomGrow = settlementZoomScale(tileZoom);
  for (const f of cityFeatures) {
    const spec = classifyPointSymbol(f, tileZoom);
    if (spec?.kind === 'city' && spec.iconTier === 0) tree.insert(computeIconBox(spec.pt, spec.halfIcon, zoomGrow));
  }
  return tree;
}
