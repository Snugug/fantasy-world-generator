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
  let navEl: HTMLElement | null = $state(null);
  let positionedBtnEl: HTMLElement | null = null;

  function clearPositionedBtn() {
    if (!positionedBtnEl) return;
    positionedBtnEl.style.position = '';
    positionedBtnEl.style.left = '';
    positionedBtnEl.style.top = '';
    positionedBtnEl.style.transform = '';
    positionedBtnEl = null;
  }

  $effect(() => {
    if (!badgeEl || !focusedScreenPos) return;
    const [sx, sy] = focusedScreenPos;
    badgeEl.style.position = 'absolute';
    badgeEl.style.left = '0';
    badgeEl.style.top = '0';
    badgeEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -18%)`;
  });

  $effect(() => {
    const featureId = focusedFeature?.id ?? null;
    const pos = focusedScreenPos;
    if (!navEl || !featureId || !pos) {
      clearPositionedBtn();
      return;
    }
    const nextBtn = navEl.querySelector<HTMLElement>(
      `[data-map-feature-id="${CSS.escape(featureId)}"]`,
    );
    if (positionedBtnEl && positionedBtnEl !== nextBtn) {
      clearPositionedBtn();
    }
    if (!nextBtn) return;
    const [sx, sy] = pos;
    nextBtn.style.position = 'absolute';
    nextBtn.style.left = '0';
    nextBtn.style.top = '0';
    nextBtn.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
    positionedBtnEl = nextBtn;
    return () => {
      clearPositionedBtn();
    };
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
</style>
