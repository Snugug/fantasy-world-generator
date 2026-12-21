// The world studio store: the last class of its chain, the one the app makes.
import type { WorkerRequest, WorkerResponse } from '../../worker/protocol.js';
import type { CityA11yCacheEntry, CityItemRef, MapA11yFeature } from '../map-a11y/model.js';
import { WorldStudioStoreActions2 } from './world-studio-store-actions2.js';
import {
  worldStudioStoreActivateMapFeature,
  worldStudioStoreCommitFocusedFeature,
  worldStudioStoreCompleteCityEntry,
  worldStudioStoreEnsureVisibleCityA11y,
  worldStudioStoreFocusMapFeature,
  worldStudioStoreRemapCameraAcrossBounds,
  worldStudioStoreRestoreCameraView,
  worldStudioStoreStepBackFromMapView,
} from './world-studio-store-activate-map-feature.js';
import { worldStudioStoreGoToCityItem } from './world-studio-store-ensure-religions-overlay-loaded.js';
import { worldStudioStoreHandleWorkerCrash } from './world-studio-store-handle-worker-crash.js';
import { worldStudioStoreHandleWorkerMessage } from './world-studio-store-handle-worker-message.js';
import {
  worldStudioStoreGoToNaturalLandmark,
  worldStudioStoreGoToSettlement,
  worldStudioStoreGoToVolcano,
  worldStudioStoreInspectTerritory,
} from './world-studio-store-inspect-territory.js';
import {
  worldStudioStoreDispatchHitTest,
  worldStudioStoreEnsureCityA11y,
  worldStudioStoreInspectPlace,
  worldStudioStoreRequestRender,
} from './world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStoreClearFocusedFeature,
  worldStudioStoreConsumePendingFocusFeatureId,
  worldStudioStoreConsumeSuppressFocusCenter,
  worldStudioStorePanByKeyboard,
  worldStudioStorePipelineRouting,
  worldStudioStoreResetViewByKeyboard,
  worldStudioStoreZoomByKeyboard,
} from './world-studio-store-refresh-save-entries.svelte.js';
import type { GeoBounds } from '@fantasy-maps/core';
import type { StudioRendererClient } from '../renderer/studio-renderer-client.js';

export class WorldStudioStore extends WorldStudioStoreActions2 {
  /** Opens the inspector on the place at `lon`, `lat` (once the worker has looked it up). */
  inspectPlace(
    this: WorldStudioStore,
    lon: number,
    lat: number,
    feature: MapA11yFeature | null = null,
    opts?: { forcedVolcanoId?: number | null; forcedNaturalLandmarkId?: string | null },
  ): void {
    return worldStudioStoreInspectPlace(this, lon, lat, feature, opts);
  }

  /** Opens the inspector directly on a realm, province, or municipality without leaving macro/regional context. */
  inspectTerritory(this: WorldStudioStore, kind: 'realm' | 'province' | 'municipality', id: number): void {
    return worldStudioStoreInspectTerritory(this, kind, id);
  }

  /** Centers/zooms onto a settlement at regional/city scale and opens the Settlement inspector on it. */
  goToSettlement(this: WorldStudioStore, settlementId: number): void {
    return worldStudioStoreGoToSettlement(this, settlementId);
  }

  /** Centers/zooms onto a volcano at regional scale and opens the Volcano inspector on it. */
  goToVolcano(this: WorldStudioStore, volcanoId: number): void {
    return worldStudioStoreGoToVolcano(this, volcanoId);
  }

  /** Centers/zooms onto a named lake, peak, or forest and opens its inspector card. */
  goToNaturalLandmark(this: WorldStudioStore, landmarkId: string): void {
    return worldStudioStoreGoToNaturalLandmark(this, landmarkId);
  }

  /**
   * Zooms to a ward or an institution of a town and opens the inspector on it (the inspector's ward
   * and institution buttons). The town's street-level details are fetched first where they are not
   * loaded yet. Keyboard focus follows to the item on the map.
   */
  goToCityItem(this: WorldStudioStore, settlementId: number, item: CityItemRef): void {
    return worldStudioStoreGoToCityItem(this, settlementId, item);
  }

  closeInspector(this: WorldStudioStore): void {
    this.inspectRequest = null;
    this.inspected = null;
  }

  dispatchHitTest(this: WorldStudioStore, lon: number, lat: number): void {
    return worldStudioStoreDispatchHitTest(this, lon, lat);
  }

  /** Registers an external paint scheduler (such as canvas.requestPaint in HTML-in-Canvas mode). */
  setRenderScheduler(this: WorldStudioStore, fn: (() => void) | null): void {
    this.renderScheduler = fn;
  }

  requestRender(this: WorldStudioStore): void {
    return worldStudioStoreRequestRender(this);
  }

  /** Returns the reactive street-level accessibility cache keyed by settlement ID. */
  getCityA11yMap(this: WorldStudioStore): ReadonlyMap<number, CityA11yCacheEntry> {
    void this.cityA11yVersion;
    return this.cityA11yCache;
  }

  /** Returns cached street-level accessibility details for a single settlement, if loaded. */
  getCityA11y(this: WorldStudioStore, settlementId: number): CityA11yCacheEntry | undefined {
    void this.cityA11yVersion;
    return this.cityA11yCache.get(settlementId);
  }

  /** Requests street-level ward and landmark metadata for a settlement when not cached or in flight. */
  ensureCityA11y(this: WorldStudioStore, settlementId: number): void {
    return worldStudioStoreEnsureCityA11y(this, settlementId);
  }

  /** Prefetches street-level accessibility details for settlements visible near the viewport at street zoom. */
  ensureVisibleCityA11y(this: WorldStudioStore): void {
    return worldStudioStoreEnsureVisibleCityA11y(this);
  }

  commitFocusedFeature(this: WorldStudioStore, 
    feature: MapA11yFeature,
    lon: number,
    lat: number,
    announcement: string | null,
  ): void {
    return worldStudioStoreCommitFocusedFeature(this, feature, lon, lat, announcement);
  }

  /** Restores a saved camera viewport position and zoom (e.g., when cancelling location search). */
  restoreCameraView(this: WorldStudioStore, lon: number, lat: number, zoom: number): void {
    return worldStudioStoreRestoreCameraView(this, lon, lat, zoom);
  }

  /** Centers the map on a semantic feature without changing zoom and updates focus/inspector state. */
  focusMapFeature(this: WorldStudioStore, feature: MapA11yFeature, options: { announce?: boolean } = {}): void {
    return worldStudioStoreFocusMapFeature(this, feature, options);
  }

  completeCityEntry(this: WorldStudioStore, settlementId: number, settlementName: string): void {
    return worldStudioStoreCompleteCityEntry(this, settlementId, settlementName);
  }

  /** Consumes any pending camera-centering suppression for a programmatically restored feature focus. */
  consumeSuppressFocusCenter(this: WorldStudioStore, featureId: string): boolean {
    return worldStudioStoreConsumeSuppressFocusCenter(this, featureId);
  }

  /** Consumes and returns the pending feature ID to focus once street-level controls mount. */
  consumePendingFocusFeatureId(this: WorldStudioStore): string | null {
    return worldStudioStoreConsumePendingFocusFeatureId(this);
  }

  /** Frames a realm or zooms into a city, ward, or landmark when activated via click or Enter. */
  activateMapFeature(this: WorldStudioStore, feature: MapA11yFeature): void {
    return worldStudioStoreActivateMapFeature(this, feature);
  }

  /** Steps back out of the current map drill-down or clears focus, returning the target feature ID to focus. */
  stepBackFromMapView(this: WorldStudioStore): { focusFeatureId: string | null } | null {
    return worldStudioStoreStepBackFromMapView(this);
  }

  /** Clears the active map feature focus badge and schedules a repaint. */
  clearFocusedFeature(this: WorldStudioStore): void {
    return worldStudioStoreClearFocusedFeature(this);
  }

  /** Pans the viewport via keyboard controls, inspects the new center, and announces the direction. */
  panByKeyboard(this: WorldStudioStore, dxPx: number, dyPx: number, directionLabel: string): void {
    return worldStudioStorePanByKeyboard(this, dxPx, dyPx, directionLabel);
  }

  /** Zooms the viewport around the center of the visible inset area and announces the zoom level. */
  zoomByKeyboard(this: WorldStudioStore, deltaZoom: number): void {
    return worldStudioStoreZoomByKeyboard(this, deltaZoom);
  }

  /** Resets the viewport to frame the full world bounds within visible insets. */
  resetViewByKeyboard(this: WorldStudioStore): void {
    return worldStudioStoreResetViewByKeyboard(this);
  }

  remapCameraAcrossBounds(this: WorldStudioStore, oldBounds: GeoBounds, newBounds: GeoBounds): void {
    return worldStudioStoreRemapCameraAcrossBounds(this, oldBounds, newBounds);
  }

  getRenderer(this: WorldStudioStore): StudioRendererClient | null {
    return this.renderer;
  }

  captureRendererRgba(this: WorldStudioStore): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    return new Promise((resolve, reject) => {
      const requestId = this.nextRequestId++;
      this.pendingCaptures.set(requestId, { resolve, reject });
      this.post({ type: 'captureRgba', requestId });
    });
  }

  post(this: WorldStudioStore, req: WorkerRequest, transfer?: Transferable[]): void {
    this.worker.post(req, transfer);
  }

  /** The worker died mid-request: show the error state (Retry restarts it) instead of hanging. */
  handleWorkerCrash(this: WorldStudioStore, message: string): void {
    return worldStudioStoreHandleWorkerCrash(this, message);
  }

  pipelineRouting(this: WorldStudioStore) {
    return worldStudioStorePipelineRouting(this);
  }

  handleWorkerMessage(this: WorldStudioStore, msg: WorkerResponse): void {
    return worldStudioStoreHandleWorkerMessage(this, msg);
  }
}
