// `worldStudioStoreScheduleTileRender`, `worldStudioStoreEnsureVisibleCityA11y`, `worldStudioStoreCommitFocusedFeature`, `worldStudioStoreRestoreCameraView`, `worldStudioStoreFocusMapFeature`, `worldStudioStoreCompleteCityEntry` and what goes with them.
import { type MapA11yFeature, STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import type { WorldStudioStore } from './world-studio-store.js';
import { clampLat, type GeoBounds, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from '@fantasy-maps/core';

/** Coalesces rapid parallel tile arrivals into one WebGL frame per display refresh. */
export function worldStudioStoreScheduleTileRender(self: WorldStudioStore, flushNow: boolean): void {
  if (flushNow || typeof requestAnimationFrame !== 'function') {
    if (self.tileRenderRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(self.tileRenderRafId);
      self.tileRenderRafId = null;
    }
    // Draw synchronously into the WebGL framebuffer before hiding the loading overlay so a
    // coalesced/dropped async `requestPaint()` can never reveal a blank canvas.
    self.renderer?.renderFrame(performance.now());
    self.renderScheduler?.();
    return;
  }
  if (self.renderScheduler) {
    self.renderScheduler();
    return;
  }
  if (self.tileRenderRafId !== null) return;
  self.tileRenderRafId = requestAnimationFrame(() => {
    self.tileRenderRafId = null;
    self.renderer?.renderFrame(performance.now());
  });
}

/** Prefetches street-level accessibility details for settlements visible near the viewport at street zoom. */
export function worldStudioStoreEnsureVisibleCityA11y(self: WorldStudioStore): void {
  if (!self.summary || !self.renderer || self.zoom < STREET_A11Y_MIN_ZOOM) return;
  const cam = self.renderer.camera;
  const radiusM = self.summary.meta.planetRadiusMeters;
  const worldPx = 512 * Math.pow(2, cam.zoom);
  for (const s of self.summary.settlements) {
    const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
    const cosLat = Math.max(0.1, Math.cos((s.lat * Math.PI) / 180));
    const pxPerMeter = worldPx / (2 * Math.PI * radiusM * cosLat);
    // Include large cities whose outer wards/landmarks extend into the viewport even when the center is off-screen
    const margin = Math.max(120, Math.min(4000, 2200 * pxPerMeter));
    if (
      sx >= -margin &&
      sx <= cam.widthPx + margin &&
      sy >= -margin &&
      sy <= cam.heightPx + margin
    ) {
      self.ensureCityA11y(s.id);
    }
  }
}

/** `WorldStudioStore.commitFocusedFeature`. */
export function worldStudioStoreCommitFocusedFeature(self: WorldStudioStore, feature: MapA11yFeature, lon: number, lat: number, announcement: string | null): void {
  self.focusedFeature = feature;
  self.cursorLon = lon;
  self.cursorLat = lat;
  self.inspectAt(lon, lat);
  // A feature reached from the keyboard is inspected as a clicked one is.
  self.inspectPlace(lon, lat, feature);
  self.saveCamera();
  if (announcement !== null) {
    self.liveAnnouncement = announcement;
  }
  self.ensureVisibleCityA11y();
  self.requestRender();
}

/** Restores a saved camera viewport position and zoom (e.g., when cancelling location search). */
export function worldStudioStoreRestoreCameraView(self: WorldStudioStore, lon: number, lat: number, zoom: number): void {
  const safeLon = Math.max(-180, Math.min(180, lon));
  const safeLat = clampLat(lat);
  if (self.renderer) {
    self.renderer.camera.centerAt(safeLon, safeLat, zoom);
    self.syncCameraFromRenderer();
  } else {
    self.centerLon = safeLon;
    self.centerLat = safeLat;
    self.zoom = zoom;
  }
  self.saveCamera();
  self.requestRender();
}

/** Centers the map on a semantic feature without changing zoom and updates focus/inspector state. */
export function worldStudioStoreFocusMapFeature(self: WorldStudioStore, feature: MapA11yFeature, options: { announce?: boolean }): void {
  const safeLon = Math.max(-180, Math.min(180, feature.lon));
  const safeLat = clampLat(feature.lat);
  if (self.renderer) {
    self.renderer.camera.centerAtInInsets(safeLon, safeLat, self.computeVisibleInsets());
    self.syncCameraFromRenderer();
  } else {
    self.centerLon = safeLon;
    self.centerLat = safeLat;
  }
  const announcement =
    options.announce !== false ? `Centered on ${feature.name}, ${feature.subtitle}.` : null;
  self.commitFocusedFeature(feature, safeLon, safeLat, announcement);
}

/** `WorldStudioStore.completeCityEntry`. */
export function worldStudioStoreCompleteCityEntry(self: WorldStudioStore, settlementId: number, settlementName: string): void {
  const cached = self.cityA11yCache.get(settlementId);
  const wards = cached?.wards ?? [];
  const landmarks = cached?.landmarks ?? [];
  const sortedWards = [...wards].sort((a, b) => a.name.localeCompare(b.name));
  const sortedLandmarks = [...landmarks].sort((a, b) =>
    a.localizedLabel.localeCompare(b.localizedLabel),
  );
  const firstId =
    sortedWards[0] !== undefined
      ? `ward-${settlementId}-${sortedWards[0].id}`
      : sortedLandmarks[0] !== undefined
        ? `landmark-${settlementId}-${sortedLandmarks[0].institutionId}`
        : null;
  self.pendingFocusFeatureId = firstId;
  if (wards.length === 0 && landmarks.length === 0) {
    self.liveAnnouncement = `Zoomed to ${settlementName} at zoom ${self.zoom.toFixed(1)}.`;
  } else {
    self.liveAnnouncement = `Entered ${settlementName}: ${wards.length} wards, ${landmarks.length} landmarks.`;
  }
}

function recordViewReturnPoint(self: WorldStudioStore, feature: MapA11yFeature): void {
  const returnFeatureId = self.focusedFeature?.id ?? feature.id;
  const inStreetView =
    self.zoom >= STREET_A11Y_MIN_ZOOM && self.activeStreetSettlementId !== null;
  const topReturn = self.viewReturnStack.at(-1);
  const shouldPushReturn =
    feature.kind === 'realm' || feature.kind === 'city'
      ? !topReturn || topReturn.featureId !== returnFeatureId
      : !topReturn ||
        topReturn.featureId !== returnFeatureId ||
        Math.abs(topReturn.zoom - self.zoom) >= 0.25;
  if (!shouldPushReturn) return;
  self.viewReturnStack = [
    ...self.viewReturnStack,
    {
      lon: self.centerLon,
      lat: self.centerLat,
      zoom: self.zoom,
      featureId: returnFeatureId,
      label: inStreetView ? 'city street view' : 'world view',
      kind: inStreetView ? 'city' : 'world',
    },
  ];
}

function positionCameraForFeature(
  self: WorldStudioStore,
  feature: MapA11yFeature,
  safeLon: number,
  safeLat: number,
): void {
  if (!self.renderer) return;
  const insets = self.computeVisibleInsets();
  if (feature.kind === 'realm') {
    self.renderer.camera.fitBoundsInInsets(feature.bounds, insets);
  } else {
    const minZoomByKind = { city: 15, 'rural-site': 14.5, ward: 16.5, landmark: 17.5 } as const;
    self.renderer.camera.centerAtInInsets(
      safeLon,
      safeLat,
      insets,
      Math.max(self.renderer.camera.zoom, minZoomByKind[feature.kind]),
    );
  }
  self.syncCameraFromRenderer();
}

/** Frames a realm or zooms into a city, ward, or landmark when activated via click or Enter. */
export function worldStudioStoreActivateMapFeature(self: WorldStudioStore, feature: MapA11yFeature): void {
  recordViewReturnPoint(self, feature);
  const safeLon = Math.max(-180, Math.min(180, feature.lon));
  const safeLat = clampLat(feature.lat);
  positionCameraForFeature(self, feature, safeLon, safeLat);

  if (feature.kind === 'city') {
    self.prewarmSettlement(feature.settlementId);
    self.pendingEnterSettlementId = null;
    self.pendingFocusFeatureId = null;
    self.activeStreetSettlementId = feature.settlementId;
    self.ensureCityA11y(feature.settlementId);
    self.commitFocusedFeature(feature, safeLon, safeLat, null);
    if (self.cityA11yCache.has(feature.settlementId)) {
      self.completeCityEntry(feature.settlementId, feature.name);
    } else {
      self.pendingEnterSettlementId = feature.settlementId;
      self.liveAnnouncement = `Zoomed to ${feature.name}. Loading districts and landmarks…`;
    }
    return;
  }

  if (feature.kind === 'realm' || feature.kind === 'rural-site') {
    if (self.zoom < STREET_A11Y_MIN_ZOOM || feature.kind === 'rural-site') {
      self.activeStreetSettlementId = null;
      self.pendingEnterSettlementId = null;
      self.pendingFocusFeatureId = null;
    }
  } else {
    self.activeStreetSettlementId = feature.settlementId;
  }

  const announcement =
    feature.kind === 'realm'
      ? `Framed realm ${feature.name}.`
      : `Zoomed to ${feature.name} at zoom ${self.zoom.toFixed(1)}.`;
  self.commitFocusedFeature(feature, safeLon, safeLat, announcement);
}

/** Steps back out of the current map drill-down or clears focus, returning the target feature ID to focus. */
export function worldStudioStoreStepBackFromMapView(self: WorldStudioStore): { focusFeatureId: string | null } | null {
  if (self.viewReturnStack.length > 0) {
    const nextStack = self.viewReturnStack.slice(0, -1);
    const prev = self.viewReturnStack[self.viewReturnStack.length - 1]!;
    self.viewReturnStack = nextStack;
    if (self.renderer) {
      self.renderer.camera.centerAt(prev.lon, prev.lat, prev.zoom);
      self.syncCameraFromRenderer();
    } else {
      self.centerLon = prev.lon;
      self.centerLat = prev.lat;
      self.zoom = prev.zoom;
    }
    if (prev.zoom < STREET_A11Y_MIN_ZOOM) {
      self.activeStreetSettlementId = null;
      self.pendingEnterSettlementId = null;
      self.pendingFocusFeatureId = null;
    }
    self.suppressNextFocusCenterId = prev.featureId;
    self.cursorLon = self.centerLon;
    self.cursorLat = self.centerLat;
    self.inspectAt(self.centerLon, self.centerLat);
    self.saveCamera();
    self.liveAnnouncement = `Returned to ${prev.label} (zoom ${self.zoom.toFixed(1)}).`;
    self.requestRender();
    return { focusFeatureId: prev.featureId };
  }

  if (self.zoom >= STREET_A11Y_MIN_ZOOM || self.activeStreetSettlementId !== null) {
    const fallbackId =
      self.focusedFeature &&
      (self.focusedFeature.kind === 'ward' || self.focusedFeature.kind === 'landmark')
        ? `city-${self.focusedFeature.settlementId}`
        : (self.focusedFeature?.id ?? null);
    self.activeStreetSettlementId = null;
    self.pendingEnterSettlementId = null;
    self.pendingFocusFeatureId = null;
    self.resetViewByKeyboard();
    self.suppressNextFocusCenterId = fallbackId;
    return { focusFeatureId: fallbackId };
  }

  if (self.focusedFeature !== null) {
    self.clearFocusedFeature();
    self.liveAnnouncement = 'Cleared map selection.';
    return { focusFeatureId: null };
  }

  return null;
}

/** `WorldStudioStore.remapCameraAcrossBounds`. */
export function worldStudioStoreRemapCameraAcrossBounds(self: WorldStudioStore, oldBounds: GeoBounds, newBounds: GeoBounds): void {
  if (!self.renderer) return;
  const [oldNx0, oldNy1] = lonLatToMercatorNormalized(oldBounds.minLon, oldBounds.minLat);
  const [oldNx1, oldNy0] = lonLatToMercatorNormalized(oldBounds.maxLon, oldBounds.maxLat);
  const [newNx0, newNy1] = lonLatToMercatorNormalized(newBounds.minLon, newBounds.minLat);
  const [newNx1, newNy0] = lonLatToMercatorNormalized(newBounds.maxLon, newBounds.maxLat);

  const oldSpanX = Math.max(1e-9, oldNx1 - oldNx0);
  const oldSpanY = Math.max(1e-9, oldNy1 - oldNy0);
  const newSpanX = Math.max(1e-9, newNx1 - newNx0);
  const newSpanY = Math.max(1e-9, newNy1 - newNy0);

  const [camNx, camNy] = lonLatToMercatorNormalized(
    self.renderer.camera.centerLon,
    self.renderer.camera.centerLat,
  );
  const relU = (camNx - oldNx0) / oldSpanX;
  const relV = (camNy - oldNy0) / oldSpanY;

  const nextNx = Math.min(1, Math.max(0, newNx0 + relU * newSpanX));
  const nextNy = Math.min(1 - 1e-7, Math.max(1e-7, newNy0 + relV * newSpanY));
  const [nextLon, nextLat] = mercatorNormalizedToLonLat(nextNx, nextNy);
  const zoomDelta = Math.log2(oldSpanX / newSpanX);

  self.renderer.camera.centerAt(
    nextLon,
    nextLat,
    Math.max(1, Math.min(20, self.renderer.camera.zoom + zoomDelta)),
  );
}
