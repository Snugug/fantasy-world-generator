<script lang="ts">
  import type { MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';
  import MapA11yContent from './MapA11yContent.svelte';

  let {
    groups,
    focusedFeature,
    focusedScreenPos,
    activeTreeItemId,
    collapsedRealmIds,
    onFocusFeature,
    onActivateFeature,
    onTreeKeyDown,
    onRealmBeforeMatch,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    focusedScreenPos: [number, number] | null;
    activeTreeItemId: string | null;
    collapsedRealmIds: ReadonlySet<string>;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onTreeKeyDown: (e: KeyboardEvent, feature: MapA11yFeature) => void;
    onRealmBeforeMatch: (realmId: string) => void;
    onNavElChange?: (el: HTMLElement | null) => void;
  } = $props();

  let badgeEl: HTMLElement | null = $state(null);

  $effect(() => {
    if (!badgeEl || !focusedScreenPos) return;
    const [sx, sy] = focusedScreenPos;
    badgeEl.style.position = 'absolute';
    badgeEl.style.left = '0';
    badgeEl.style.top = '0';
    badgeEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -18%)`;
  });
</script>

<div class="map-a11y-fallback-overlay" data-testid="map-a11y-fallback-overlay">
  <MapA11yContent
    {groups}
    {focusedFeature}
    {activeTreeItemId}
    {collapsedRealmIds}
    htmlInCanvas={false}
    {onFocusFeature}
    {onActivateFeature}
    {onTreeKeyDown}
    {onRealmBeforeMatch}
    onBadgeElChange={(el) => (badgeEl = el)}
    {onNavElChange}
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
</style>
