// A map with two countries that the keyboard handlers can be driven on without a browser.
//
// The map's own code runs for real: the key handlers, the layer steps, the store's camera moves
// and the camera. What stands in for the browser is small and written out here: an element is an
// object that can take focus, focusing a map item tells the map so (the item's `onfocus`), and a
// key goes to the focused item first and then to the map unless the item stopped it (bubbling).
// Enter on an item is a click on it, as it is on a button.
import { vi } from 'vitest';
import {
  mapViewportViewFocusFeatureInPlace,
  mapViewportViewInspectedFeature,
  mapViewportViewOnFeatureKeyDown,
} from '../../src/lib/components/MapViewport.view/map-viewport-view-on-feature-key-down.js';
import { mapViewportViewOnViewportKeyDown } from '../../src/lib/components/MapViewport.view/map-viewport-view-on-viewport-key-down.js';
import {
  mapViewportViewFocusFeatureButtonById,
  mapViewportViewFocusRestoredTarget,
  mapViewportViewOnActivateFeature,
  mapViewportViewOnFocusFeature,
  mapViewportViewStepUpOneLayer,
} from '../../src/lib/components/MapViewport.view/map-viewport-view-sync-drawable-geometries.js';
import type { MapViewportView } from '../../src/lib/components/MapViewport.view/map-viewport-view.svelte.js';
import { buildRealmA11yGroups, indexA11yFeatures, type MapA11yFeature } from '../../src/lib/map-a11y/model.js';
import { ViewportCamera } from '../../src/lib/renderer/camera.js';
import {
  worldStudioStoreActivateMapFeature,
  worldStudioStoreCommitFocusedFeature,
  worldStudioStoreCompleteCityEntry,
  worldStudioStoreFocusMapFeature,
  worldStudioStoreStepBackFromMapView,
} from '../../src/lib/worldStore/world-studio-store-activate-map-feature.js';
import { worldStudioStoreOnCameraMoved } from '../../src/lib/worldStore/world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStoreClearFocusedFeature,
  worldStudioStoreConsumeSuppressFocusCenter,
  worldStudioStorePanByKeyboard,
  worldStudioStoreResetViewByKeyboard,
  worldStudioStoreZoomByKeyboard,
} from '../../src/lib/worldStore/world-studio-store-refresh-save-entries.svelte.js';
import {
  worldStudioStoreComputeVisibleInsets,
  worldStudioStoreSyncCameraFromRenderer,
  type WorldStudioStore,
} from '../../src/lib/worldStore/world-studio-store.js';
import type { WorldSummary } from '../../src/worker/protocol.js';

/** Sunreach (the larger: Solara) and Northmark (Frosthold, then Pinewatch). */
export const WORLD_BOUNDS = { minLon: -20, minLat: 20, maxLon: 20, maxLat: 60 };

function summary(): WorldSummary {
  return {
    meta: { bounds: WORLD_BOUNDS, planetRadiusMeters: 6_371_000 },
    polities: [
      { id: 1, name: 'Northmark', colorHex: '#446688', capitalSettlementId: 10 },
      { id: 2, name: 'Sunreach', colorHex: '#aa8844', capitalSettlementId: 20 },
    ],
    polityGeo: {
      1: { anchorLon: -5, anchorLat: 50, bounds: { minLon: -10, minLat: 45, maxLon: 0, maxLat: 55 } },
      2: { anchorLon: 8, anchorLat: 35, bounds: { minLon: 2, minLat: 30, maxLon: 14, maxLat: 40 } },
    },
    cultures: [],
    settlements: [
      { id: 11, name: 'Pinewatch', polityId: 1, administrativeTier: 'municipal', population: 3200, lon: -6, lat: 49 },
      { id: 10, name: 'Frosthold', polityId: 1, administrativeTier: 'capital', population: 18000, lon: -4, lat: 51 },
      { id: 20, name: 'Solara', polityId: 2, administrativeTier: 'capital', population: 42000, lon: 8, lat: 35 },
    ],
  } as unknown as WorldSummary;
}

/** Solara's quarters and landmark, as the worker sends them once the town is entered. */
const SOLARA_STREETS = {
  wards: [
    { id: 'w2', name: 'Old Quarter', landUse: 'civic', lon: 8.03, lat: 35.03, outline: [] },
    { id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] },
  ],
  landmarks: [
    { institutionId: 'i1', localizedLabel: 'Grand Lighthouse', kind: 'harbor', scale: 'monumental', lon: 8.02, lat: 35.02 },
  ],
};

interface FakeElement {
  tagName: string;
  isContentEditable: boolean;
  dataset: Record<string, string>;
  isConnected: boolean;
  closest(): null;
  focus(): void;
}

function fakeStore(camera: ViewportCamera) {
  const noop = (): void => {};
  const store = {
    renderer: { camera },
    summary: summary(),
    centerLon: 0,
    centerLat: 0,
    zoom: 0,
    viewportWidth: 0,
    viewportHeight: 0,
    cursorLon: 0,
    cursorLat: 0,
    atlasExpanded: true,
    layersExpanded: false,
    viewReturnStack: [] as WorldStudioStore['viewReturnStack'],
    focusedFeature: null as MapA11yFeature | null,
    activeStreetSettlementId: null as number | null,
    pendingEnterSettlementId: null as number | null,
    pendingFocusFeatureId: null as string | null,
    suppressNextFocusCenterId: null as string | null,
    cityA11yCache: new Map([[20, SOLARA_STREETS]]),
    inspected: null as { feature: MapA11yFeature } | null,
    inspectorShown: false,
    liveAnnouncement: '',
    inspectAt: noop,
    saveCamera: noop,
    requestRender: noop,
    ensureVisibleCityA11y: noop,
    ensureCityA11y: noop,
    prewarmSettlement: noop,
    prewarmVisibleSettlements: noop,
    inspectPlace(_lon: number, _lat: number, feature: MapA11yFeature) {
      store.inspected = { feature };
      store.inspectorShown = true;
    },
    closeInspector() {
      store.inspectorShown = false;
    },
  };
  const self = store as unknown as WorldStudioStore;
  const whole = Object.assign(store, {
    computeVisibleInsets: () => worldStudioStoreComputeVisibleInsets(self),
    syncCameraFromRenderer: () => worldStudioStoreSyncCameraFromRenderer(self),
    onCameraMoved: () => worldStudioStoreOnCameraMoved(self),
    commitFocusedFeature: (f: MapA11yFeature, lon: number, lat: number, say: string | null) =>
      worldStudioStoreCommitFocusedFeature(self, f, lon, lat, say),
    completeCityEntry: (id: number, name: string) => worldStudioStoreCompleteCityEntry(self, id, name),
    focusMapFeature: (f: MapA11yFeature, o: { announce?: boolean } = {}) => worldStudioStoreFocusMapFeature(self, f, o),
    activateMapFeature: (f: MapA11yFeature) => worldStudioStoreActivateMapFeature(self, f),
    stepBackFromMapView: () => worldStudioStoreStepBackFromMapView(self),
    clearFocusedFeature: () => worldStudioStoreClearFocusedFeature(self),
    consumeSuppressFocusCenter: (id: string) => worldStudioStoreConsumeSuppressFocusCenter(self, id),
    panByKeyboard: (dx: number, dy: number, dir: string) => worldStudioStorePanByKeyboard(self, dx, dy, dir),
    zoomByKeyboard: (dz: number) => worldStudioStoreZoomByKeyboard(self, dz),
    resetViewByKeyboard: () => worldStudioStoreResetViewByKeyboard(self),
  });
  whole.syncCameraFromRenderer();
  whole.resetViewByKeyboard();
  whole.liveAnnouncement = '';
  return whole;
}

function fakeView(store: ReturnType<typeof fakeStore>, doc: { activeElement: FakeElement | null }) {
  const buttons = new Map<string, FakeElement>();
  const element = (tagName: string, onFocus: () => void = () => {}): FakeElement => {
    const el: FakeElement = {
      tagName,
      isContentEditable: false,
      dataset: {},
      isConnected: true,
      closest: () => null,
      focus() {
        doc.activeElement = el;
        onFocus();
      },
    };
    return el;
  };
  const view = {
    props: { store },
    activeLayer: null as MapViewportView['activeLayer'],
    lastMatchedSelectionKey: '',
    suppressNextFocusFromSelectionId: null,
    suppressNextFocusAnnounceId: null,
    navEl: { contains: (t: unknown) => [...buttons.values()].includes(t as FakeElement) },
    inspector: { enter: vi.fn() },
    schedulePaint: () => {},
    openFinder: vi.fn(),
    get a11yGroups() {
      return buildRealmA11yGroups(store.summary, store.cityA11yCache as never, store.zoom, store.activeStreetSettlementId);
    },
    get featureById() {
      return indexA11yFeatures(view.a11yGroups);
    },
    findFeatureButton(id: string | null): FakeElement | null {
      const feature = id ? view.featureById.get(id) : undefined;
      if (!feature) return null;
      if (!buttons.has(feature.id)) {
        const btn = element('BUTTON', () => mapViewportViewOnFocusFeature(self, view.featureById.get(feature.id)!));
        btn.dataset.mapFeatureId = feature.id;
        buttons.set(feature.id, btn);
      }
      return buttons.get(feature.id)!;
    },
  };
  const self = view as unknown as MapViewportView;
  const whole = Object.assign(view, {
    canvasEl: element('CANVAS', () => {
      view.activeLayer = null;
      store.clearFocusedFeature();
    }),
    focusFeatureButtonById: (id: string | null) => mapViewportViewFocusFeatureButtonById(self, id),
    onActivateFeature: (f: MapA11yFeature) => mapViewportViewOnActivateFeature(self, f),
    focusRestoredTarget: (id: string | null) => mapViewportViewFocusRestoredTarget(self, id),
    stepUpOneLayer: (f: MapA11yFeature | null) => mapViewportViewStepUpOneLayer(self, f),
    inspectedFeature: () => mapViewportViewInspectedFeature(self, store.inspected as never),
    focusFeatureInPlace: (f: MapA11yFeature) => mapViewportViewFocusFeatureInPlace(self, f),
  });
  return { view: whole, self };
}

/** The studio at the whole-world view on a 1440x900 screen, with focus on the map. */
export function mapKeyboardStudio() {
  const doc = { activeElement: null as FakeElement | null };
  vi.stubGlobal('document', doc);
  const camera = new ViewportCamera({ centerLon: 0, centerLat: 0, zoom: 1, widthPx: 1440, heightPx: 900 });
  const store = fakeStore(camera);
  const { view, self } = fakeView(store, doc);
  const canvas = view.canvasEl;
  canvas.focus();

  const focusedId = (): string | null => doc.activeElement?.dataset.mapFeatureId ?? null;
  /** Presses `key` on whatever has focus. */
  const press = (key: string, shiftKey = false): void => {
    const target = doc.activeElement!;
    let stopped = false;
    let prevented = false;
    const e = {
      key,
      shiftKey,
      target,
      currentTarget: target,
      preventDefault: () => void (prevented = true),
      stopPropagation: () => void (stopped = true),
    } as unknown as KeyboardEvent;
    const feature = view.featureById.get(focusedId() ?? '');
    if (feature) mapViewportViewOnFeatureKeyDown(self, e, feature);
    if (!stopped) mapViewportViewOnViewportKeyDown(self, e);
    if (feature && key === 'Enter' && !prevented) mapViewportViewOnActivateFeature(self, feature);
  };
  /**
   * Moves focus to the first item inside the town just entered. In the app an effect does this
   * once the town's items are on the page.
   */
  const focusFirstItemInside = (): void => view.findFeatureButton(store.pendingFocusFeatureId)!.focus();
  const layer = (): string => view.activeLayer?.kind ?? 'map';
  return { store, camera, view, press, focusedId, focusFirstItemInside, layer, onMap: () => doc.activeElement === canvas };
}
