<script lang="ts">
  import MapA11yContent from './MapA11yContent.svelte';
  import MapLocationFinder from './MapLocationFinder.svelte';
  import MapInspector from './MapInspector.svelte';
  import { createMapViewportView, type MapViewportProps } from './MapViewport.view.svelte.js';

  let { store }: MapViewportProps = $props();
  const view = createMapViewportView({
    get store() {
      return store;
    },
  });
</script>

<!-- Delegates map keyboard shortcuts from child canvas and layered map navigation. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={view.shellEl}
  class="map-viewport-shell"
  class:is-layer-active={view.activeLayer !== null}
  data-map-layer={view.activeLayer?.kind ?? 'canvas'}
  onkeydown={view.onViewportKeyDown}
  onfocusout={view.onShellFocusOut}
>
  {#if view.htmlInCanvas}
    <canvas
      bind:this={view.renderCanvasEl}
      class="map-render-canvas"
      aria-hidden="true"
    ></canvas>
  {/if}
  <canvas
    bind:this={view.canvasEl}
    class="map-canvas"
    data-testid="map-canvas"
    tabindex="0"
    content={view.htmlInCanvas ? 'drawable' : undefined}
    aria-label="Interactive fantasy world map"
    aria-describedby="map-keyboard-help"
    data-center-lon={store.centerLon.toFixed(4)}
    data-center-lat={store.centerLat.toFixed(4)}
    data-zoom={store.zoom.toFixed(3)}
    data-pending-tiles={store.pendingTileCount}
    data-capital-screen-x={store.inspectableCapitalScreen
      ? store.inspectableCapitalScreen[0].toFixed(2)
      : undefined}
    data-capital-screen-y={store.inspectableCapitalScreen
      ? store.inspectableCapitalScreen[1].toFixed(2)
      : undefined}
    data-capital-name-screen-x={store.inspectableCapitalNameScreen
      ? store.inspectableCapitalNameScreen[0].toFixed(2)
      : undefined}
    data-capital-name-screen-y={store.inspectableCapitalNameScreen
      ? store.inspectableCapitalNameScreen[1].toFixed(2)
      : undefined}
    onfocus={(e) => {
      if (e.target === view.canvasEl && !view.finderOpen) {
        view.activeLayer = null;
        store.clearFocusedFeature();
      }
    }}
    data-hovered-label={view.hoveredLabel?.id ?? undefined}
    onpointerdown={view.onPointerDown}
    onpointermove={view.onPointerMove}
    onpointerup={view.onPointerUp}
    onpointercancel={view.onPointerCancel}
    onlostpointercapture={view.onLostPointerCapture}
    onclick={view.onCanvasClick}
    onpointerleave={() => {
      view.hoveredLabel = null;
      view.hoveredNaturalLandmarkId = null;
      view.hoveredVolcanoId = null;
    }}
    onwheel={view.onWheel}
    style:cursor={view.isInteracting
      ? 'grabbing'
      : view.hoveredLabel || view.hoveredNaturalLandmarkId || view.hoveredVolcanoId !== null
        ? 'pointer'
        : 'grab'}
  >
    {#if view.htmlInCanvas}
      <MapA11yContent
        groups={view.a11yGroups}
        focusedFeature={store.focusedFeature}
        focusFrame={view.focusFrame}
        htmlInCanvas={true}
        onFocusFeature={view.onFocusFeature}
        onActivateFeature={view.onActivateFeature}
        onFeatureKeyDown={view.onFeatureKeyDown}
        onBadgeElChange={(el) => (view.focusBadgeEl = el)}
        onNavElChange={(el) => (view.navEl = el)}
      />
    {/if}
  </canvas>

  {#if !view.htmlInCanvas && view.FallbackOverlay}
    <view.FallbackOverlay
      groups={view.a11yGroups}
      featureById={view.featureById}
      focusedFeature={store.focusedFeature}
      focusFrame={view.focusFrame}
      focusedScreenPos={view.focusedScreenPos}
      projectFeature={view.projectFeature}
      viewportWidth={store.viewportWidth}
      viewportHeight={store.viewportHeight}
      cameraKey={view.cameraKey}
      onFocusFeature={view.onFocusFeature}
      onActivateFeature={view.onActivateFeature}
      onFeatureKeyDown={view.onFeatureKeyDown}
      onNavElChange={(el) => (view.navEl = el)}
    />
  {/if}

  <MapInspector
    bind:this={view.inspector}
    {store}
    cameraKey={view.cameraKey}
    hoveredNaturalLandmarkId={view.hoveredNaturalLandmarkId}
    hoveredWard={view.hoveredLabel?.kind === 'ward'
      ? { settlementId: view.hoveredLabel.settlementId, wardId: view.hoveredLabel.wardId }
      : null}
    restoreFocus={view.restoreFocusFromInspector}
  />

  <MapLocationFinder
    open={view.finderOpen}
    groups={view.a11yGroups}
    activeLayer={view.activeLayer}
    focusSeq={view.finderFocusSeq}
    onPreviewFeature={view.onFinderPreview}
    onSelectFeature={view.onFinderSelect}
    onClose={view.closeFinderDismissed}
  />

  <p id="map-keyboard-help" class="visually-hidden">
    Use arrow keys to pan, plus and minus to zoom, 0 to reset view, Control+F or slash to find a location, or Enter to browse realms and cities inside the map; with a details popup open, Enter goes into the item it shows. Inside a map layer, arrow keys move between items, Enter goes deeper, Escape steps back out, and Tab leaves the map. On an item, Space shows or hides its details popup. While the popup is open, Tab moves into it, Shift+Tab reaches its header controls, Tab wraps within it, Escape comes back to the item, and Escape on the item closes the popup. Closing the popup from inside it always comes back to the item it showed.
  </p>
  <div
    class="visually-hidden map-live-region"
    role="status"
    aria-live="polite"
    aria-atomic="true"
    data-testid="map-live-region"
  >
    {store.liveAnnouncement}
  </div>
</div>

<style>
  @import './MapViewport.css';
</style>
