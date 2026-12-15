<script lang="ts">
  import type { MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';
  import MapA11yContent from './MapA11yContent.svelte';

  let {
    groups,
    featureById,
    focusedFeature,
    focusFrame,
    focusedScreenPos,
    projectFeature,
    viewportWidth,
    viewportHeight,
    cameraKey,
    onFocusFeature,
    onActivateFeature,
    onFeatureKeyDown,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    featureById: ReadonlyMap<string, MapA11yFeature>;
    focusedFeature: MapA11yFeature | null;
    focusFrame: { width: number; height: number; labelDrawn: boolean } | null;
    focusedScreenPos: [number, number] | null;
    projectFeature: (lon: number, lat: number) => [number, number] | null;
    viewportWidth: number;
    viewportHeight: number;
    cameraKey: string;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onFeatureKeyDown: (e: KeyboardEvent, feature: MapA11yFeature) => void;
    onNavElChange?: (el: HTMLElement | null) => void;
  } = $props();

  let badgeEl: HTMLElement | null = $state(null);
  let navEl: HTMLElement | null = $state(null);

  $effect(() => {
    void focusedFeature;
    if (!badgeEl || !focusedScreenPos) return;
    const [sx, sy] = focusedScreenPos;
    const reticle = badgeEl.querySelector<HTMLElement>('.focus-reticle');
    const anchorY = reticle
      ? reticle.offsetTop + reticle.offsetHeight * 0.5
      : badgeEl.offsetHeight * 0.5;
    badgeEl.style.position = 'absolute';
    badgeEl.style.left = '0';
    badgeEl.style.top = '0';
    badgeEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${(sy - anchorY).toFixed(1)}px, 0) translateX(-50%)`;
  });

  let cachedBtnEntries: Array<{ btn: HTMLElement; lon: number; lat: number }> = [];

  $effect(() => {
    void groups;
    if (!navEl) {
      cachedBtnEntries = [];
      return;
    }
    const entries: Array<{ btn: HTMLElement; lon: number; lat: number }> = [];
    for (const btn of navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
      const feature = featureById.get(btn.dataset.mapFeatureId ?? '');
      if (feature) entries.push({ btn, lon: feature.lon, lat: feature.lat });
    }
    cachedBtnEntries = entries;
  });

  $effect(() => {
    void cameraKey;
    void groups;
    if (cachedBtnEntries.length === 0) return;
    const vw = viewportWidth;
    const vh = viewportHeight;
    for (let i = 0; i < cachedBtnEntries.length; i++) {
      const entry = cachedBtnEntries[i]!;
      const pos = projectFeature(entry.lon, entry.lat);
      if (
        pos &&
        Number.isFinite(pos[0]) &&
        Number.isFinite(pos[1]) &&
        pos[0] >= -64 &&
        pos[0] <= vw + 64 &&
        pos[1] >= -64 &&
        pos[1] <= vh + 64
      ) {
        entry.btn.style.transform = `translate3d(${pos[0].toFixed(1)}px, ${pos[1].toFixed(1)}px, 0) translate(-50%, -50%)`;
      } else {
        entry.btn.style.transform = 'translate3d(-999px, -999px, 0)';
      }
    }
  });
</script>

<div class="map-a11y-fallback-overlay" data-testid="map-a11y-fallback-overlay">
  <MapA11yContent
    {groups}
    {focusedFeature}
    {focusFrame}
    htmlInCanvas={false}
    {onFocusFeature}
    {onActivateFeature}
    {onFeatureKeyDown}
    onBadgeElChange={(el) => (badgeEl = el)}
    onNavElChange={(el) => {
      navEl = el;
      onNavElChange?.(el);
    }}
  />
</div>

<style>
  .map-a11y-fallback-overlay {
    position: absolute;
    inset: 0;
    z-index: 10;
    pointer-events: none;
    overflow: clip;
  }

  .map-a11y-fallback-overlay :global(.map-a11y-btn) {
    position: absolute;
    top: 0;
    left: 0;
  }
</style>
