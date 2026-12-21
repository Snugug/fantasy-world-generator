import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE, type MapStyleSpec } from '../../map-style/index.js';
import { CARTOGRAPHIC_OVERLAYS } from '../../studioHelpers/cartographic-overlays';
import { defineSlice } from '../registry';

export interface ViewStyle {
  activeStyleId: string;
  layerVisibility: Record<string, Record<string, boolean>>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function isViewStyle(v: unknown): v is ViewStyle {
  if (!isObject(v)) return false;
  if (!BUILT_IN_STYLES.some((s) => s.id === v.activeStyleId)) return false;
  if (!isObject(v.layerVisibility)) return false;
  return Object.values(v.layerVisibility).every(
    (perStyle) => isObject(perStyle) && Object.values(perStyle).every((b) => typeof b === 'boolean'),
  );
}

export const viewStyleSlice = defineSlice<ViewStyle>({
  key: 'view.style',
  version: 1,
  defaults: () => ({ activeStyleId: CLEAN_ATLAS_STYLE.id, layerVisibility: {} }),
  validate: isViewStyle,
});

/**
 * Returns a clone of `style` with known layer overrides applied, plus only the overrides that matched
 * a layer. For multi-layer overlay groups in `CARTOGRAPHIC_OVERLAYS`, sibling layers absent from
 * legacy saved overrides inherit the primary (or first saved) member's visibility.
 */
export function applyStyleOverrides(
  style: MapStyleSpec,
  overrides: Record<string, boolean> | undefined,
): { style: MapStyleSpec; pruned: Record<string, boolean> } {
  const next = structuredClone(style);
  const pruned: Record<string, boolean> = {};
  if (!overrides) return { style: next, pruned };
  const layerById = new Map(next.layers.map((layer) => [layer.id, layer]));
  for (const layer of next.layers) {
    if (Object.hasOwn(overrides, layer.id)) {
      layer.visible = overrides[layer.id]!;
      pruned[layer.id] = overrides[layer.id]!;
    }
  }
  for (const def of CARTOGRAPHIC_OVERLAYS) {
    if (def.layerIds.length <= 1) continue;
    let inherited: boolean | undefined;
    for (const lid of def.layerIds) {
      if (Object.hasOwn(overrides, lid)) {
        inherited = overrides[lid]!;
        break;
      }
    }
    if (inherited === undefined) continue;
    for (const lid of def.layerIds) {
      if (Object.hasOwn(overrides, lid)) continue;
      const layer = layerById.get(lid);
      if (layer) {
        layer.visible = inherited;
        pruned[lid] = inherited;
      }
    }
  }
  return { style: next, pruned };
}
