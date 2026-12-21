// `MapViewportViewState1`.
import { type CanvasPaintEventLike, type HtmlInCanvasElement, supportsHtmlInCanvas } from '../../map-a11y/feature-detect.js';
import {
  buildRealmA11yGroups,
  indexA11yFeatures,
  type MapA11yFeature,
  type MapNavLayer,
  STREET_A11Y_MIN_ZOOM,
} from '../../map-a11y/model.js';
import { mapLabelBox } from '../../map-label-box.js';
import { isOverlayChecked } from '../../studioHelpers.js';
import type { WorldStudioStore } from '../../worldStore.svelte.js';
import type MapInspector from '../MapInspector.svelte';
import { type FallbackComponent, type MapViewportProps, pendingMapViewportProps } from './map-viewport-props.js';
import {
  mapViewportViewCapturePinchBaseline,
  mapViewportViewCloseFinderDismissed,
  mapViewportViewFocusFeatureInPlace,
  mapViewportViewInspectedFeature,
  mapViewportViewOnFeatureKeyDown,
  mapViewportViewOnFinderSelect,
  mapViewportViewOnSelectionChange,
  mapViewportViewOnShellFocusOut,
  mapViewportViewRestoreFocusFromInspector,
} from './map-viewport-view-on-feature-key-down.js';
import {
  mapViewportViewOnCanvasClick,
  mapViewportViewOnLostPointerCapture,
  mapViewportViewOnPointerCancel,
  mapViewportViewOnPointerDown,
  mapViewportViewOnPointerMove,
  mapViewportViewOnPointerUp,
  mapViewportViewOnWheel,
  mapViewportViewReleasePointerIfCaptured,
  mapViewportViewResetPointers,
} from './map-viewport-view-on-pointer-up.js';
import type { ActivePointerEntry } from './map-viewport-view-pointer.js';
import {
  type ClickableSymbolResult,
  mapViewportViewApplyHoveredSymbol,
  mapViewportViewFindClickableSymbolAt,
  mapViewportViewOnViewportKeyDown,
} from './map-viewport-view-on-viewport-key-down.js';
import {
  mapViewportViewApplyCanvasSize,
  mapViewportViewFocusFeatureButtonById,
  mapViewportViewFocusRestoredTarget,
  mapViewportViewHandleCanvasPaint,
  mapViewportViewOnActivateFeature,
  mapViewportViewOnFocusFeature,
  mapViewportViewOpenFinder,
  mapViewportViewSchedulePaint,
  mapViewportViewStepUpOneLayer,
  mapViewportViewSyncDrawableGeometries,
  mapViewportViewUpdateDrawableGeometry,
} from './map-viewport-view-sync-drawable-geometries.js';
import type { MapViewportView } from './map-viewport-view.svelte.js';
import type { StudioRendererClient } from '../../renderer/studio-renderer-client.js';

/** The state of `MapViewportView` (1 of 2): its fields, as they were declared. */
export class MapViewportViewState1 {
  /** This object as the whole `MapViewportView` it is (a field's set-up may reach a method declared further down the chain). */
  protected get self(): MapViewportView {
    return this as unknown as MapViewportView;
  }

  /** The component's props, read live. Set before any other field so their set-up can read them. */
  readonly props: MapViewportProps = pendingMapViewportProps.now!;

  readonly projectFeature = (lon: number, lat: number): [number, number] | null => {
    const r = this.props.store.getRenderer();
    if (!r) return null;
    return r.camera.lonLatToScreen(lon, lat);
  };

  readonly schedulePaint = () => mapViewportViewSchedulePaint(this);

  readonly applyCanvasSize = (
    cssW: number,
    cssH: number,
    pixelW: number,
    pixelH: number,
    syncRender: boolean,) => mapViewportViewApplyCanvasSize(this, cssW, cssH, pixelW, pixelH, syncRender);

  readonly syncCanvasSize = () => {
    if (!this.canvasEl) return;
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvasEl.clientWidth || window.innerWidth;
    const h = this.canvasEl.clientHeight || window.innerHeight;
    this.applyCanvasSize(w, h, Math.floor(w * dpr), Math.floor(h * dpr), true);
  };

  readonly getBadgeAnchorY = (el: HTMLElement, fallbackH: number): number => {
    const reticle = el.querySelector<HTMLElement>('.focus-reticle');
    if (reticle) {
      return reticle.offsetTop + reticle.offsetHeight * 0.5;
    }
    return (el.offsetHeight || fallbackH) * 0.5;
  };

  readonly updateDrawableGeometry = (
    htmlCanvas: HtmlInCanvasElement,
    el: HTMLElement,
    sx: number,
    sy: number,
    fallbackW: number,
    fallbackH: number,
    useCache = false,
    offsetY = 0,) => mapViewportViewUpdateDrawableGeometry(this, htmlCanvas, el, sx, sy, fallbackW, fallbackH, useCache, offsetY);

  readonly clearDrawableGeometry = (htmlCanvas: HtmlInCanvasElement, el: HTMLElement) => {
    if (!this.activeGeometryEls.has(el)) return;
    htmlCanvas.clearElementGeometry?.(el);
    this.activeGeometryEls.delete(el);
  };

  readonly syncDrawableGeometries = (htmlCanvas: HtmlInCanvasElement, renderer: StudioRendererClient) => mapViewportViewSyncDrawableGeometries(this, htmlCanvas, renderer);

  readonly handleCanvasPaint = (event: CanvasPaintEventLike) => mapViewportViewHandleCanvasPaint(this, event);

  readonly findFeatureButton = (featureId: string | null): HTMLElement | null => {
    if (!this.navEl || !featureId) return null;
    for (const el of this.navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
      if (el.dataset.mapFeatureId === featureId) return el;
    }
    return null;
  };

  readonly focusFeatureButtonById = (featureId: string | null) => mapViewportViewFocusFeatureButtonById(this, featureId);

  readonly onFocusFeature = (feature: MapA11yFeature) => mapViewportViewOnFocusFeature(this, feature);

  readonly onActivateFeature = (feature: MapA11yFeature) => mapViewportViewOnActivateFeature(this, feature);

  readonly focusRestoredTarget = (featureId: string | null) => mapViewportViewFocusRestoredTarget(this, featureId);

  readonly stepUpOneLayer = (currentFeature: MapA11yFeature | null) => mapViewportViewStepUpOneLayer(this, currentFeature);

  readonly openFinder = () => mapViewportViewOpenFinder(this);

  readonly onFinderPreview = (feature: MapA11yFeature) => {
    this.finderDidPreview = true;
    this.props.store.focusMapFeature(feature, { announce: false });
  };

  readonly closeFinderDismissed = () => mapViewportViewCloseFinderDismissed(this);

  readonly onFinderSelect = (feature: MapA11yFeature) => mapViewportViewOnFinderSelect(this, feature);

  readonly onSelectionChange = () => mapViewportViewOnSelectionChange(this);

  readonly onFeatureKeyDown = (e: KeyboardEvent, feature: MapA11yFeature) => mapViewportViewOnFeatureKeyDown(this, e, feature);

  /** Focus comes back from the inspector to the item it was showing, at its depth on the map, without moving the map or reopening the inspector. */
  readonly restoreFocusFromInspector = (from: HTMLElement | null, inspected: WorldStudioStore['inspected']) =>
    void mapViewportViewRestoreFocusFromInspector(this, from, inspected);

  readonly inspectedFeature = () => mapViewportViewInspectedFeature(this, this.props.store.inspected);

  readonly focusFeatureInPlace = (feature: MapA11yFeature) => mapViewportViewFocusFeatureInPlace(this, feature);

  readonly onShellFocusOut = (e: FocusEvent) => mapViewportViewOnShellFocusOut(this, e);

  readonly capturePinchBaseline = () => mapViewportViewCapturePinchBaseline(this);

  readonly onViewportKeyDown = (e: KeyboardEvent) => mapViewportViewOnViewportKeyDown(this, e);

  readonly onPointerDown = (e: PointerEvent) => mapViewportViewOnPointerDown(this, e);

  /**
   * Finds the visible clickable map symbol (realm, city, ward, city landmark, rural site, volcano,
   * or natural landmark) actually drawn on screen under `(sx, sy)`.
   */
  readonly findClickableSymbolAt = (
    sx: number,
    sy: number,
    extraPadPx: number = 0,
  ): ClickableSymbolResult | null => mapViewportViewFindClickableSymbolAt(this, sx, sy, extraPadPx);

  readonly applyHoveredSymbol = (hitSym: ClickableSymbolResult | null): void =>
    mapViewportViewApplyHoveredSymbol(this, hitSym);

  readonly onPointerMove = (e: PointerEvent) => mapViewportViewOnPointerMove(this, e);

  readonly releasePointerIfCaptured = (pointerId: number) => mapViewportViewReleasePointerIfCaptured(this, pointerId);

  readonly resetPointers = () => mapViewportViewResetPointers(this);

  readonly onPointerUp = (e: PointerEvent) => mapViewportViewOnPointerUp(this, e);

  readonly onPointerCancel = (e: PointerEvent) => mapViewportViewOnPointerCancel(this, e);

  readonly onLostPointerCapture = (e: PointerEvent) => mapViewportViewOnLostPointerCapture(this, e);

  readonly onCanvasClick = (e: MouseEvent) => mapViewportViewOnCanvasClick(this, e);

  readonly onWheel = (e: WheelEvent) => mapViewportViewOnWheel(this, e);

  shellEl!: HTMLDivElement;

  canvasEl!: HTMLCanvasElement;

  renderCanvasEl: HTMLCanvasElement | undefined = undefined;

  canvasAttached = false;

  readonly htmlInCanvas = supportsHtmlInCanvas();

  FallbackOverlay: FallbackComponent | null = $state(null);

  focusBadgeEl: HTMLElement | null = $state(null);

  navEl: HTMLElement | null = $state(null);

  finderOpen = $state(false);

  finderFocusSeq = $state(0);

  finderReturnFocusEl: HTMLElement | null = null;

  finderPreLayer: MapNavLayer | null = null;

  finderPreFeature: MapA11yFeature | null = null;

  finderPreCamera: { lon: number; lat: number; zoom: number } | null = null;

  finderDidPreview = false;

  lastMatchedSelectionKey = '';

  suppressNextFocusAnnounceId: string | null = null;

  suppressNextFocusFromSelectionId: string | null = null;

  focusBadgeDirty = false;

  prevFocusBadgeEl: HTMLElement | null = null;

  activeLayer = $state<MapNavLayer | null>(null);

  readonly activeGeometryEls = new WeakSet<HTMLElement>();

  btnSizeCache = new WeakMap<HTMLElement, { w: number; h: number }>();

  warnedGeometrySync = false;

  navGeometryRevision = 0;

  lastNavGeometryKey = '';

  readonly activePointers = new Map<number, ActivePointerEntry>();

  readonly capturedPointers = new Set<number>();

  isInteracting = $state(false);

  hoveredLabel = $state<MapA11yFeature | null>(null);

  hoveredNaturalLandmarkId = $state<string | null>(null);

  hoveredVolcanoId = $state<number | null>(null);

  downClientX = 0;

  downClientY = 0;

  downPointerType = 'mouse';

  maxMoveDist = 0;

  hasPanned = false;

  hadMultiTouch = false;

  lastPointerGestureEndMs = 0;

  prevPinchMid: { x: number; y: number } | null = null;

  prevPinchDist = 0;

  streetA11yEnabled = $derived(this.props.store.zoom >= STREET_A11Y_MIN_ZOOM);

  a11yGroups = $derived(
    buildRealmA11yGroups(
      this.props.store.summary,
      this.props.store.getCityA11yMap(),
      this.streetA11yEnabled ? STREET_A11Y_MIN_ZOOM : 0,
      this.props.store.activeStreetSettlementId,
    ),
  );

  featureById = $derived(indexA11yFeatures(this.a11yGroups));

  cameraKey = $derived(
    `${this.props.store.centerLon.toFixed(5)}|${this.props.store.centerLat.toFixed(5)}|${this.props.store.zoom.toFixed(4)}|${this.props.store.viewportWidth}|${this.props.store.viewportHeight}`,
  );

  /**
   * The frame round the focused realm, ward or landmark: the size of its name as the map draws it,
   * and whether the map is drawing that name now (its labels switched on, at a zoom that shows them).
   * Where it is not, the frame carries the name itself.
   */
  focusFrame = $derived.by((): { width: number; height: number; labelDrawn: boolean } | null => {
    const f = this.props.store.focusedFeature;
    const atlas = this.props.store.summary?.glyphAtlas;
    if (!f || f.kind === 'city' || f.kind === 'rural-site' || !atlas) return null;
    const zoom = this.props.store.zoom;
    const labelDrawn =
      f.kind === 'realm'
        ? isOverlayChecked(this.props.store.activeStyle, 'country-labels')
        : isOverlayChecked(this.props.store.activeStyle, 'city-labels') && zoom >= (f.kind === 'ward' ? 14.0 : 15.0);
    return { ...mapLabelBox(f.name, f.kind, zoom, atlas), labelDrawn };
  });

  focusedScreenPos = $derived.by((): [number, number] | null => {
    const f = this.props.store.focusedFeature;
    if (!f) return null;
    void this.cameraKey;
    return this.projectFeature(f.lon, f.lat);
  });

  inspector: MapInspector | undefined = $state();

  lastSummaryRef: typeof this.props.store.summary = null;
}
