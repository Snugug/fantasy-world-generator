<script lang="ts">
  import { type Religion } from '@fantasy-maps/core';
  import { formatSlugLabel, formatWardCultureTag } from '../studioHelpers.js';
  import type { FeatureInspectorView, FeatureInspectorProps } from './FeatureInspector.view.svelte.js';

  let { view, hit, store }: { view: FeatureInspectorView; hit: NonNullable<FeatureInspectorProps['hit']>; store: FeatureInspectorProps['store'] } = $props();
  const holyStatus = $derived(hit.settlement ? view.holyStatusFor(hit.settlement) : null);
  const streetHolyStatus = $derived(view.streetReligion?.religion && holyStatus && view.streetReligion.religion.id === holyStatus.religion.id
        ? holyStatus
        : null);
  const activeWard = $derived(hit.settlement && view.subject.kind === 'street'
        ? (hit.ward ??
          (view.subject.ward
            ? (hit.settlement.wards.find((w) => w.id === view.subject.ward?.id) ?? null)
            : null))
        : null);
  const activeWardTagLabel = $derived(activeWard?.cultureTag
        ? formatWardCultureTag(
            activeWard.cultureTag,
            activeWard.cultureId,
            store.summary?.cultures ?? [],
          )
        : null);
  const ruinedPrecursorCulture = $derived(hit.settlement?.architecture?.layeringMode === 'reoccupied-ruin' &&
      hit.settlement.architecture.substrateCultureId !== undefined
        ? (store.summary?.cultures ?? []).find(
            (c) => c.id === hit.settlement?.architecture?.substrateCultureId,
          ) ?? null
        : null);
  const isRuinedLandmarkHit = $derived(Boolean(hit.landmark?.ruined));
  const craftSubjectKind = $derived(view.subject.kind === 'street' && !hit.periUrbanGood
        ? view.props.feature?.kind === 'landmark'
          ? view.props.feature.landmarkKind
          : hit.landmark
            ? hit.landmark.kind
            : (hit.building?.kind ?? null)
        : null);
  const urbanCraftOutput = $derived(hit.settlement && craftSubjectKind
        ? view.resolveUrbanCraftOutput(craftSubjectKind, hit.settlement)
        : null);
</script>

{#if hit.settlement && (view.subject.ward || view.subject.landUse || view.streetReligion || activeWardTagLabel || isRuinedLandmarkHit || urbanCraftOutput || hit.periUrbanGood || (hit.building && hit.periUrbanLabel))}
  {@const townId = hit.settlement.id}
  <div class="street-focus-block" data-testid="inspector-street-focus">
    {#if urbanCraftOutput}
      <div class="fact-row" data-testid="inspector-craft-output">
        <abbr class="metric-chip" title={urbanCraftOutput.verb}>
          <span class="material-symbols-outlined" aria-hidden="true">
            {urbanCraftOutput.verb === 'Sells'
              ? 'storefront'
              : urbanCraftOutput.verb === 'Stores'
                ? 'inventory_2'
                : 'handyman'}
          </span>
          <span>{urbanCraftOutput.verb}: {urbanCraftOutput.wares}</span>
        </abbr>
      </div>
    {/if}
    {#if (hit.building && hit.periUrbanLabel) || hit.periUrbanGood}
      <div class="fact-row" data-testid="inspector-periurban-produce">
        {#if hit.building && hit.periUrbanLabel}
          <abbr class="metric-chip" title="Parcel">
            <span class="material-symbols-outlined" aria-hidden="true">grass</span>
            <span>{hit.periUrbanLabel}</span>
          </abbr>
        {/if}
        {#if hit.periUrbanGood}
          <abbr class="metric-chip" title="Primary produce">
            <span class="material-symbols-outlined" aria-hidden="true">category</span>
            <span>Produces: {formatSlugLabel(hit.periUrbanGood)}</span>
          </abbr>
        {/if}
      </div>
    {/if}
    {#if isRuinedLandmarkHit}
      <div class="fact-row">
        <abbr class="metric-chip" data-testid="inspector-ruin-badge" title="Ancient precursor ruin">
          <span class="material-symbols-outlined" aria-hidden="true">castle</span>
          <span>
            <span class="visually-hidden">Heritage: </span>Ancient Ruin{ruinedPrecursorCulture ? ` · ${ruinedPrecursorCulture.name}` : ''}
          </span>
        </abbr>
      </div>
    {/if}
    {#if view.streetReligion}
      <div class="street-religion-section" data-testid="inspector-building-religion">
        <div class="street-religion-row">
          <span class="material-symbols-outlined realm-row-icon" title="Religion" aria-hidden="true">flare</span>
          {#if view.streetReligion.religion}
            <span class="faith-dot" style:background-color={view.streetReligion.religion.colorHex} aria-hidden="true"></span>
          {/if}
          <span class="faith-name"><span class="visually-hidden">Religion: </span>{view.streetReligion.label}</span>
          {#if streetHolyStatus}
            <span class="context-sep" aria-hidden="true">·</span>
            <span class="holy-role">{streetHolyStatus.role}</span>
          {/if}
        </div>
        {#if view.streetReligion.religion}
          {@const rel = view.streetReligion.religion}
          {@const supreme = rel.deities[0]}
          {@const litLang = view.liturgicalLanguageFor(rel)}
          {@const topSpoken = view.sortedSettlementLanguages(hit.settlement)[0]}
          {@const showLiturgical = Boolean(litLang && litLang.id !== topSpoken?.language.id)}
          {#if supreme || rel.tenets.length > 0 || showLiturgical}
            <dl class="religion-facts" data-testid="inspector-building-religion-details">
              {#if supreme}
                <div>
                  <dt>{view.FIGURE_LABEL[supreme.kind]}</dt>
                  <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
                </div>
              {/if}
              {#if rel.tenets.length > 0}
                <div>
                  <dt>Tenets</dt>
                  <dd>{rel.tenets.join(', ')}</dd>
                </div>
              {/if}
              {#if showLiturgical && litLang}
                <div data-testid="inspector-liturgical-language">
                  <dt>Liturgy</dt>
                  <dd>{litLang.name}</dd>
                </div>
              {/if}
            </dl>
          {/if}
        {/if}
      </div>
    {/if}
    {#if view.subject.ward || view.subject.landUse || activeWardTagLabel}
      <div class="fact-row">
        {#if view.subject.ward}
          {@const ward = view.subject.ward}
          <button type="button" class="item-chip with-sign" title="Ward" onclick={() => store.goToCityItem(townId, { kind: 'ward', wardId: ward.id })}>
            <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
            <span><span class="visually-hidden">Ward: </span>{ward.name}</span>
          </button>
        {/if}
        {#if view.subject.landUse}
          <abbr class="metric-chip" title="Land use">
            <span class="material-symbols-outlined" aria-hidden="true">category</span>
            <span><span class="visually-hidden">Land use: </span>{view.subject.landUse}</span>
          </abbr>
        {/if}
        {#if activeWardTagLabel}
          <abbr class="metric-chip" data-testid="inspector-ward-culture-tag" title="Cultural heritage">
            <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
            <span><span class="visually-hidden">Cultural quarter: </span>{activeWardTagLabel}</span>
          </abbr>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  @import './FeatureInspectorStreet.styles.css';
</style>

