<script lang="ts">
  import AirshipIcon from './AirshipIcon.svelte';
  import { createFeatureInspectorView, type FeatureInspectorProps } from './FeatureInspector.view.svelte.js';
  import FeatureInspectorMoveMenu from './FeatureInspectorMoveMenu.svelte';
  import NaturalAndRuralInspectorBody from './inspector/NaturalAndRuralInspectorBody.svelte';
  import RouteInspectorBody from './inspector/RouteInspectorBody.svelte';
  import SettlementInspectorBody from './inspector/SettlementInspectorBody.svelte';
  import StreetInspectorBody from './inspector/StreetInspectorBody.svelte';
  import TerritoryInspectorBody from './inspector/TerritoryInspectorBody.svelte';
  import WaterfallInspectorBody from './inspector/WaterfallInspectorBody.svelte';

  let {
    store,
    hit: shownHit,
    feature = null,
    territory = null,
    forcedVolcanoId = null,
    forcedNaturalLandmarkId = null,
    onclose,
    onkeydown,
    clearBadge = false,
    customPos = null,
    onPositionChange,
    onResetPosition,
    onAnnounceMove,
    onHoverWard,
    el = $bindable(),
  }: FeatureInspectorProps = $props();

  const view = createFeatureInspectorView({
    get store() {
      return store;
    },
    get hit() {
      return shownHit;
    },
    get feature() {
      return feature;
    },
    get territory() {
      return territory;
    },
    get forcedVolcanoId() {
      return forcedVolcanoId;
    },
    get forcedNaturalLandmarkId() {
      return forcedNaturalLandmarkId;
    },
    get onclose() {
      return onclose;
    },
    get onkeydown() {
      return onkeydown;
    },
    get clearBadge() {
      return clearBadge;
    },
    get customPos() {
      return customPos;
    },
    get onPositionChange() {
      return onPositionChange;
    },
    get onResetPosition() {
      return onResetPosition;
    },
    get onAnnounceMove() {
      return onAnnounceMove;
    },
    get onHoverWard() {
      return onHoverWard;
    },
    get el() {
      return el;
    },
    set el(value) {
      el = value;
    },
  });

  /** A moved or docked inspector keeps the height it had when placed; new content scrolls inside. */
  let placedHeight: number | null = $state(null);
  $effect(() => {
    if (!customPos) placedHeight = null;
    else if (placedHeight === null && el) placedHeight = el.getBoundingClientRect().height;
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside
  bind:this={el}
  popover="manual"
  class="studio-panel inspector-card"
  class:clear-badge={clearBadge}
  class:repositioned={view.repositioned}
  class:dragging={view.dragging}
  style:left={customPos ? `${customPos.left}px` : undefined}
  style:top={customPos ? `${customPos.top}px` : undefined}
  style:height={customPos && placedHeight !== null ? `${placedHeight}px` : undefined}
  data-testid="feature-inspector"
  data-repositioned={view.repositioned ? 'true' : 'false'}
  aria-labelledby="inspector-title"
  onkeydown={view.handleAsideKeyDown}
>
  <header class="inspector-head">
    {#if view.subject.isAirship}
      <span
        class="head-icon-wrap"
        data-testid="inspector-kind"
        data-kind={view.subject.kicker}
        title={view.subject.kicker ?? undefined}
      >
        <AirshipIcon class="head-icon" />
      </span>
    {:else if view.subject.icon}
      <span
        class="material-symbols-outlined head-icon"
        title={view.subject.kicker ?? undefined}
        aria-hidden="true"
        data-testid="inspector-kind"
        data-kind={view.subject.kicker}
      >
        {view.subject.icon}
      </span>
    {/if}
    <h2 id="inspector-title" class="head-title">
      {#if view.subject.swatchHex}<span class="terrain-dot" style:background={view.subject.swatchHex} aria-hidden="true"></span>{/if}<span data-testid="inspector-title">{view.subject.title}</span>{#if view.subject.kicker && view.subject.kicker !== view.subject.title}<span class="visually-hidden">, {view.subject.kicker}</span>{/if}
    </h2>
    <FeatureInspectorMoveMenu {view} />
    <button type="button" class="close-btn" data-testid="inspector-close" aria-label="Close" title="Close" onclick={onclose}>
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
  </header>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    bind:this={view.bodyEl}
    class="inspector-body studio-scroller"
    data-testid="inspector-body"
    role="region"
    aria-labelledby="inspector-title"
    tabindex="0"
  >
    {#if (view.subject.kind === 'realm' || view.subject.kind === 'province' || view.subject.kind === 'municipality') && view.territoryModel}
      <TerritoryInspectorBody {store} model={view.territoryModel} onNavigateBreadcrumb={view.navigateBreadcrumb} />
    {:else if view.subject.kind === 'volcano' || view.subject.kind === 'natural-landmark' || view.subject.kind === 'water'}
      <NaturalAndRuralInspectorBody {view} {store} hit={shownHit} {feature} />
    {:else if !shownHit}
      <div class="loading-telemetry" role="status">Loading…</div>
    {:else if view.subject.kind === 'settlement' && shownHit.settlement}
      <SettlementInspectorBody {view} {store} hit={shownHit} settlement={shownHit.settlement} {onHoverWard} />
    {:else if view.subject.kind === 'ward' || view.subject.kind === 'landmark' || view.subject.kind === 'building'}
      <StreetInspectorBody {view} {store} hit={shownHit} />
    {:else if view.subject.kind === 'waterfall' && shownHit.waterfall}
      <WaterfallInspectorBody {view} {store} hit={shownHit} waterfall={shownHit.waterfall} />
    {:else if view.subject.kind === 'route' && shownHit.route}
      <RouteInspectorBody {store} hit={shownHit} route={shownHit.route} />
    {:else}
      <NaturalAndRuralInspectorBody {view} {store} hit={shownHit} {feature} />
    {/if}
  </div>
</aside>

<style>
  @import './FeatureInspector.styles.css';
</style>
