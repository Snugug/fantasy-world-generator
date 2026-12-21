// `worldStudioStoreSelectBuiltInStyle`, `worldStudioStoreToggleOverlay`, `worldStudioStoreToggleLayer`, `worldStudioStoreGoToCityItem`.
import { cityItemFeature, type CityItemRef } from '../map-a11y/model.js';
import { viewStyleSlice } from '../persistence/slices/index.js';
import { loadStyleWithOverrides, recordLayerVisibility } from '../persistence/studio-session.svelte.js';
import { applyOverlayVisibility, applyTransportTechToStyle, effectiveLayerVisibility } from '../studioHelpers.js';
import type { WorldStudioStore } from './world-studio-store.js';

/** `WorldStudioStore.selectBuiltInStyle`. */
export function worldStudioStoreSelectBuiltInStyle(self: WorldStudioStore, styleId: string): void {
  const next = loadStyleWithOverrides(styleId);
  if (!next) return;
  self.activeStyle = next;
  viewStyleSlice.update((v) => {
    v.activeStyleId = styleId;
  });
  if (self.renderer) {
    self.renderer.setStyle(applyTransportTechToStyle(next, self.builtTransportTech));
    self.requestRender();
  }
}

/** `WorldStudioStore.toggleOverlay`. */
export function worldStudioStoreToggleOverlay(self: WorldStudioStore, overlayId: string, visible: boolean): void {
  const mutatedLayerIds = applyOverlayVisibility(self.activeStyle, overlayId, visible);
  recordLayerVisibility(self.activeStyle, mutatedLayerIds);
  if (self.renderer && mutatedLayerIds.length > 0) {
    for (const lid of mutatedLayerIds) {
      const layer = self.activeStyle.layers.find((l) => l.id === lid);
      if (layer) {
        self.renderer.setLayerVisibility(
          lid,
          effectiveLayerVisibility(lid, layer.visible !== false, self.builtTransportTech),
        );
      }
    }
    self.requestRender();
  }
}

/** `WorldStudioStore.toggleLayer`. */
export function worldStudioStoreToggleLayer(self: WorldStudioStore, layerId: string, visible: boolean): void {
  const layer = self.activeStyle.layers.find((l) => l.id === layerId);
  if (!layer) return;
  layer.visible = visible;
  recordLayerVisibility(self.activeStyle, [layerId]);
  if (self.renderer) {
    self.renderer.setLayerVisibility(
      layerId,
      effectiveLayerVisibility(layerId, visible, self.builtTransportTech),
    );
    self.requestRender();
  }
}

/**
 * Zooms to a ward or an institution of a town and opens the inspector on it (the inspector's ward
 * and institution buttons). The town's street-level details are fetched first where they are not
 * loaded yet. Keyboard focus follows to the item on the map.
 */
export function worldStudioStoreGoToCityItem(self: WorldStudioStore, settlementId: number, item: CityItemRef): void {
  const cached = self.cityA11yCache.get(settlementId);
  if (!cached) {
    self.pendingCityItem = { settlementId, item };
    self.ensureCityA11y(settlementId);
    return;
  }
  self.pendingCityItem = null;
  const cityName = self.summary?.settlements.find((s) => s.id === settlementId)?.name ?? '';
  const feature = cityItemFeature(settlementId, cityName, cached, item);
  if (!feature) return;
  self.activateMapFeature(feature);
  self.pendingFocusFeatureId = feature.id;
}
