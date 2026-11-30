// `worldStudioStoreSelectBuiltInStyle`, `worldStudioStoreCollectOrderedCachedTileCoords`, `worldStudioStoreEnsureReligionsOverlayLoaded`, `worldStudioStoreEnsureLanguagesOverlayLoaded`, `worldStudioStoreCollectOrderedCachedCoords`, `worldStudioStoreToggleOverlay` and what goes with them.
import { cityItemFeature, type CityItemRef } from '../map-a11y/model.js';
import { viewStyleSlice } from '../persistence/slices/index.js';
import { loadStyleWithOverrides, recordLayerVisibility } from '../persistence/studio-session.svelte.js';
import { applyOverlayVisibility, applyTransportTechToStyle, effectiveLayerVisibility, isOverlayChecked } from '../studioHelpers.js';
import { tileCoordKey } from '../tile-scheduler.js';
import type { WorldStudioStore } from './world-studio-store.js';
import type { TileCoord } from '@fantasy-maps/core';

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
    self.ensureReligionsOverlayLoaded();
    self.ensureLanguagesOverlayLoaded();
    self.ensureCulturesOverlayLoaded();
    self.ensureProvincesOverlayLoaded();
    self.ensureMunicipalitiesOverlayLoaded();
    self.ensureLandUseOverlayLoaded();
    self.requestRender();
  }
}

/** `WorldStudioStore.collectOrderedCachedTileCoords`. */
export function worldStudioStoreCollectOrderedCachedTileCoords(self: WorldStudioStore): TileCoord[] {
  if (!self.renderer) return [];
  const cached = self.renderer.getCachedTileCoords();
  const cachedByKey = new Map<string, TileCoord>();
  for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

  // Order visible tiles first so on-screen tiles patch in the very first batch
  const ordered: TileCoord[] = [];
  const seen = new Set<string>();
  for (const v of self.renderer.camera.visibleTiles(20)) {
    const k = tileCoordKey(v);
    if (cachedByKey.has(k) && !seen.has(k)) {
      seen.add(k);
      ordered.push(cachedByKey.get(k)!);
    }
  }
  for (const [k, c] of cachedByKey) {
    if (!seen.has(k)) ordered.push(c);
  }
  return ordered;
}

/**
 * Lazily triggers Religions, Volcanoes, and Seismic Zones overlay compilation & cached-tile
 * patching only when enabled (or reloaded with them persisted ON). Cold loads pay 0 ms when off.
 */
export function worldStudioStoreEnsureReligionsOverlayLoaded(self: WorldStudioStore): void {
  if (!self.summary || !self.renderer) return;
  if (
    isOverlayChecked(self.activeStyle, 'religions') &&
    self.religionsOverlayRequestedWorldSeq !== self.worldSeq
  ) {
    self.religionsOverlayRequestedWorldSeq = self.worldSeq;
    self.post({
      type: 'enableReligionsOverlay',
      epoch: self.tileEpoch,
      coords: self.collectOrderedCachedTileCoords(),
    });
  }
  if (
    self.summary.hasTectonics &&
    isOverlayChecked(self.activeStyle, 'volcanoes') &&
    self.volcanoesOverlayRequestedWorldSeq !== self.worldSeq
  ) {
    self.volcanoesOverlayRequestedWorldSeq = self.worldSeq;
    self.post({
      type: 'enableVolcanoesOverlay',
      epoch: self.tileEpoch,
      coords: self.collectOrderedCachedTileCoords(),
    });
  }
  if (
    self.summary.hasTectonics &&
    isOverlayChecked(self.activeStyle, 'seismic-zones') &&
    self.seismicOverlayRequestedWorldSeq !== self.worldSeq
  ) {
    self.seismicOverlayRequestedWorldSeq = self.worldSeq;
    self.post({
      type: 'enableSeismicOverlay',
      epoch: self.tileEpoch,
      coords: self.collectOrderedCachedTileCoords(),
    });
  }
  if (
    isOverlayChecked(self.activeStyle, 'cells') &&
    self.cellsOverlayRequestedWorldSeq !== self.worldSeq
  ) {
    self.cellsOverlayRequestedWorldSeq = self.worldSeq;
    self.post({
      type: 'enableCellsOverlay',
      epoch: self.tileEpoch,
      coords: self.collectOrderedCachedTileCoords(),
    });
  }
}

/**
 * Lazily triggers Languages overlay GeoJSON compilation & cached-tile patching only when the
 * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
 */
export function worldStudioStoreEnsureLanguagesOverlayLoaded(self: WorldStudioStore): void {
  if (!self.summary || !self.renderer) return;
  if (!isOverlayChecked(self.activeStyle, 'languages')) return;
  if (self.languagesOverlayRequestedWorldSeq === self.worldSeq) return;
  self.languagesOverlayRequestedWorldSeq = self.worldSeq;

  const cached = self.renderer.getCachedTileCoords();
  const cachedByKey = new Map<string, TileCoord>();
  for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

  // Order visible tiles first so on-screen tiles patch in the very first batch
  const ordered: TileCoord[] = [];
  const seen = new Set<string>();
  for (const v of self.renderer.camera.visibleTiles(20)) {
    const k = tileCoordKey(v);
    if (cachedByKey.has(k) && !seen.has(k)) {
      seen.add(k);
      ordered.push(cachedByKey.get(k)!);
    }
  }
  for (const [k, c] of cachedByKey) {
    if (!seen.has(k)) ordered.push(c);
  }

  self.post({ type: 'enableLanguagesOverlay', epoch: self.tileEpoch, coords: ordered });
}

/** `WorldStudioStore.collectOrderedCachedCoords`. */
export function worldStudioStoreCollectOrderedCachedCoords(self: WorldStudioStore): TileCoord[] {
  if (!self.renderer) return [];
  const cached = self.renderer.getCachedTileCoords();
  const cachedByKey = new Map<string, TileCoord>();
  for (const c of cached) cachedByKey.set(tileCoordKey(c), c);

  // Order visible tiles first so on-screen tiles patch in the very first batch
  const ordered: TileCoord[] = [];
  const seen = new Set<string>();
  for (const v of self.renderer.camera.visibleTiles(20)) {
    const k = tileCoordKey(v);
    if (cachedByKey.has(k) && !seen.has(k)) {
      seen.add(k);
      ordered.push(cachedByKey.get(k)!);
    }
  }
  for (const [k, c] of cachedByKey) {
    if (!seen.has(k)) ordered.push(c);
  }
  return ordered;
}

/** `WorldStudioStore.toggleOverlay`. */
export function worldStudioStoreToggleOverlay(self: WorldStudioStore, overlayId: string, visible: boolean): void {
  const mutatedLayerIds = applyOverlayVisibility(self.activeStyle, overlayId, visible);
  recordLayerVisibility(self.activeStyle, mutatedLayerIds);
  if (
    visible &&
    (overlayId === 'religions' ||
      overlayId === 'volcanoes' ||
      overlayId === 'seismic-zones' ||
      overlayId === 'cells')
  ) {
    self.ensureReligionsOverlayLoaded();
  }
  if (overlayId === 'languages' && visible) {
    self.ensureLanguagesOverlayLoaded();
  }
  if (overlayId === 'cultures' && visible) {
    self.ensureCulturesOverlayLoaded();
  }
  if (overlayId === 'provinces' && visible) {
    self.ensureProvincesOverlayLoaded();
  }
  if (overlayId === 'municipalities' && visible) {
    self.ensureMunicipalitiesOverlayLoaded();
  }
  if (overlayId === 'land-use' && visible) {
    self.ensureLandUseOverlayLoaded();
  }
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
  if (
    visible &&
    (layerId === 'religions' ||
      layerId === 'volcanoes' ||
      layerId === 'seismic-zones' ||
      layerId === 'fault-lines' ||
      layerId === 'cells')
  ) {
    self.ensureReligionsOverlayLoaded();
  }
  if (layerId === 'languages' && visible) {
    self.ensureLanguagesOverlayLoaded();
  }
  if (layerId === 'cultures' && visible) {
    self.ensureCulturesOverlayLoaded();
  }
  if (
    (layerId === 'provinces' || layerId === 'province-borders' || layerId === 'province-labels') &&
    visible
  ) {
    self.ensureProvincesOverlayLoaded();
  }
  if (
    (layerId === 'municipalities' ||
      layerId === 'municipality-borders' ||
      layerId === 'municipality-labels') &&
    visible
  ) {
    self.ensureMunicipalitiesOverlayLoaded();
  }
  if (layerId === 'land-use' && visible) {
    self.ensureLandUseOverlayLoaded();
  }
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
