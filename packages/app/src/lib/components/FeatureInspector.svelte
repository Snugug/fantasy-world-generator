<script lang="ts">
  import FeatureInspectorRealm from './FeatureInspectorRealm.svelte';
  import FeatureInspectorStreet from './FeatureInspectorStreet.svelte';
  import FeatureInspectorSettlement from './FeatureInspectorSettlement.svelte';
  import FeatureInspectorGround from './FeatureInspectorGround.svelte';
  import FeatureInspectorMoveMenu from './FeatureInspectorMoveMenu.svelte';
  import { resolveInstitutionLabel, resolveLandmarkPalimpsestStyle, resolveSettlementScaleBand, type Religion, type SettlementArchitecture } from '@fantasy-maps/core';
  import { formatArchitectureHeritage, formatElevation, formatLanguageMeta, formatPrecipitation, formatSlugLabel, formatSubstrateSummary, formatTemperature, formatWardCultureTag, isOverlayChecked } from '../studioHelpers.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../town-standing.js';
  import AirshipIcon from './AirshipIcon.svelte';
  import { createFeatureInspectorView, type FeatureInspectorProps } from './FeatureInspector.view.svelte.js';

  let {
    store,
    hit: shownHit,
    feature = null,
    onclose,
    onkeydown,
    clearBadge = false,
    customPos = null,
    onPositionChange,
    onResetPosition,
    onAnnounceMove,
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
    get el() {
      return el;
    },
    set el(value) {
      el = value;
    },
  });
</script>

<aside
  bind:this={el}
  popover="manual"
  data-testid="feature-inspector"
  data-repositioned={view.repositioned ? 'true' : 'false'}
  aria-labelledby="inspector-title"
  class="studio-panel inspector-card"
  class:clear-badge={clearBadge}
  class:repositioned={view.repositioned}
  class:dragging={view.dragging}
  style:left={customPos ? `${customPos.left}px` : undefined}
  style:top={customPos ? `${customPos.top}px` : undefined}
  onkeydown={view.handleAsideKeyDown}
>
  <!-- The header stays put: what is inspected, and the close button. The body scrolls under it. -->
  <header class="inspector-head" class:draggable={view.dragReady}>
    <span class="material-symbols-outlined head-icon" title={view.subject.kicker} aria-hidden="true" data-testid="inspector-kind" data-kind={view.subject.kicker}>{view.subject.icon}</span>
    <h2 class="head-title" id="inspector-title">
      <span data-testid="inspector-title">{view.subject.title}</span>{#if view.subject.kicker}<span class="visually-hidden">, {view.subject.kicker}</span>{/if}
    </h2>
  </header>
  <!-- The body takes focus (it scrolls from the keyboard). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div bind:this={view.bodyEl} class="inspector-body studio-scroller" data-testid="inspector-body" role="region" aria-labelledby="inspector-title" tabindex="0">
  {#if shownHit}
    {@const hit = shownHit}
    <!-- First the thing inspected, then the ground it stands on. -->
    <FeatureInspectorRealm {view} />
    <FeatureInspectorStreet {view} {hit} {store} />

    {@const inspectedRuralSite =
      feature?.kind === 'rural-site'
        ? ((store.summary?.ruralSites ?? []).find((r) => r.id === feature.siteId) ?? hit.ruralSite)
        : hit.ruralSite}
    {#if inspectedRuralSite}
      {@const site = inspectedRuralSite}
      <div class="rural-site-card" data-testid="inspector-rural-site">
        {#if hit.building}
          <div class="fact-row">
            <abbr class="metric-chip" title="Structure">
              <span class="material-symbols-outlined" aria-hidden="true">home</span>
              <span>{view.buildingKindLabel(hit.building.kind)}</span>
            </abbr>
          </div>
        {/if}
        <dl class="fact-list">
          {#if hit.periUrbanLabel}
            <div>
              <dt>Parcel</dt>
              <dd>{hit.periUrbanLabel}</dd>
            </div>
          {/if}
          <div>
            <dt>Produces</dt>
            <dd>{site.specialty}</dd>
          </div>
        </dl>
      </div>
    {/if}

    {#if hit.volcano && isOverlayChecked(store.activeStyle, 'volcanoes')}
      <div class="fact-row" data-testid="inspector-volcano">
        <abbr class="metric-chip" title="Tectonic setting">
          <span class="material-symbols-outlined" aria-hidden="true">volcano</span>
          <span>{formatSlugLabel(hit.volcano.tectonicSetting)}</span>
        </abbr>
        <abbr class="metric-chip" title="Summit elevation">
          <span class="material-symbols-outlined" aria-hidden="true">elevation</span>
          <span>{formatElevation(hit.volcano.elevationMeters, store.distanceUnit)}</span>
        </abbr>
      </div>
    {/if}

    <FeatureInspectorSettlement {view} {hit} {store} />

    <FeatureInspectorGround {view} {hit} {store} />
  {/if}
  </div>
  <FeatureInspectorMoveMenu {view} />
  <!-- Last in the tab order (after the body and its buttons), drawn in the header's corner. -->
  <button type="button" class="close-btn" data-testid="inspector-close" aria-label="Close" title="Close" onclick={onclose}>
    <span class="material-symbols-outlined" aria-hidden="true">close</span>
  </button>
</aside>

<style>
  @import './FeatureInspector.styles.css';
</style>
