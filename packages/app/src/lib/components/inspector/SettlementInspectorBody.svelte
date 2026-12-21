<script lang="ts">
  import { resolveSettlementScaleBand, type Settlement } from '@fantasy-maps/core';
  import type { HitTestResult } from '../../renderer/hit-types.js';
  import { buildBreadcrumbs, STRATA_ORDER } from '../../inspector/inspector-model.js';
  import { formatArchitectureHeritage, formatLanguageMeta, formatSlugLabel } from '../../studioHelpers.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../../town-standing.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import type { FeatureInspectorView } from '../FeatureInspector.view.svelte.js';
  import InspectorBreadcrumbs from './InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './InspectorTerrainFooter.svelte';

  let {
    view,
    store,
    hit,
    settlement: s,
    onHoverWard,
  }: {
    view: FeatureInspectorView;
    store: WorldStudioStore;
    hit: HitTestResult;
    settlement: Settlement;
    onHoverWard?: (ward: { settlementId: number; wardId: string } | null) => void;
  } = $props();

  const parents = $derived(view.resolveParents(hit, s));
  const crumbs = $derived(buildBreadcrumbs(parents));
  const faiths = $derived(view.sortedSettlementFaiths(s));
  const langs = $derived(view.sortedSettlementLanguages(s));
  const townCultures = $derived(view.sortedSettlementCultures(s));
  const scale = $derived(resolveSettlementScaleBand(s.population));
  const bucket = $derived(wealthBucket(s.economy.prosperity, view.worldProsperity));
  const character = $derived(townCharacter(s.economy.sectors, scale));
  const trade = $derived(townTrade(s.economy.surplusDeficit));
  const maxShare = $derived(
    Math.max(0.01, ...STRATA_ORDER.map((st) => s.economy.wealthShares[st.id] ?? 0)),
  );
  const holyStatus = $derived(view.holyStatusFor(s));
  const institutions = $derived(view.prioritizeInstitutions(s.institutions));
</script>

{#if crumbs.length > 0}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
{/if}
<div class="settlement-card tabular" data-testid="inspector-settlement">
  <div class="fact-row">
    <span class="metric-item" title="Population">
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
      <span class="visually-hidden">Population: </span>
      <span>{s.population.toLocaleString('en-US')}</span>
    </span>
    <span class="metric-item" data-testid="settlement-culture-style" title="Architectural style">
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">architecture</span>
      <span class="visually-hidden">Architecture: </span>
      <span data-testid="settlement-architecture">
        {s.architecture
          ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? [])
          : 'Vernacular'}
      </span>
    </span>
  </div>

  <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="inspector-wealth-label">
    <h3 class="figure-title" id="inspector-wealth-label">
      <span data-testid="inspector-character">{townSummary(bucket, character)}</span>
    </h3>
    <ol class="strata">
      {#each STRATA_ORDER as stratum (stratum.id)}
        {@const share = s.economy.wealthShares[stratum.id] ?? 0}
        <li>
          <span class="stratum-plot">
            <span class="stratum-share">{Math.round(share * 100)}%</span>
            <span
              class="stratum-bar ws-{stratum.id}"
              style:height="{Math.max(0.25, (share / maxShare) * 3.5).toFixed(3)}rem"
            ></span>
          </span>
          <span class="stratum-label">{stratum.label}</span>
        </li>
      {/each}
    </ol>
    {#if trade.sells.length > 0 || trade.buys.length > 0}
      <dl class="trade-lines" data-testid="inspector-trade">
        {#if trade.sells.length > 0}
          <div><dt>Sells</dt><dd>{trade.sells.map(formatSlugLabel).join(', ')}</dd></div>
        {/if}
        {#if trade.buys.length > 0}
          <div><dt>Buys</dt><dd>{trade.buys.map(formatSlugLabel).join(', ')}</dd></div>
        {/if}
      </dl>
    {/if}
  </section>

  {#if faiths.length > 0}
    <section class="faith-block" data-testid="inspector-religions" aria-labelledby="inspector-religions-heading">
      <h3 class="block-heading" id="inspector-religions-heading">
        <span class="material-symbols-outlined" aria-hidden="true">flare</span>
        <span>Religions</span>
      </h3>
      {#if holyStatus}
        {@const supreme = holyStatus.religion.deities[0]}
        {@const litLang = view.liturgicalLanguageFor(holyStatus.religion)}
        <div class="holy-callout" data-testid="inspector-holy-site">
          <div class="holy-head">
            <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
            <span class="holy-role">{holyStatus.role}</span>
            <span class="faith-dot" style:background={holyStatus.religion.colorHex} aria-hidden="true"></span>
            <span class="faith-name">{holyStatus.religion.name}</span>
          </div>
          <dl class="religion-facts">
            {#if supreme}
              <div>
                <dt>{view.FIGURE_LABEL[supreme.kind]}</dt>
                <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
              </div>
            {/if}
            {#if holyStatus.religion.tenets.length > 0}
              <div>
                <dt>Tenets</dt>
                <dd>{holyStatus.religion.tenets.join(', ')}</dd>
              </div>
            {/if}
            {#if litLang}
              <div data-testid="inspector-liturgical-language">
                <dt>Liturgical</dt>
                <dd>{litLang.name}</dd>
              </div>
            {/if}
          </dl>
        </div>
      {/if}
      <div class="faith-bar" aria-hidden="true">
        {#each faiths as f (f.religion.id)}
          <span
            class="faith-bar-seg"
            style:flex-grow={f.share}
            style:background={f.religion.colorHex}
            title="{f.religion.name}: {Math.round(f.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="faith-list">
        {#each faiths as f (f.religion.id)}
          {@const pct = Math.round(f.share * 100)}
          {#if pct >= 1}
            <li class="faith-row">
              <span class="faith-dot" style:background={f.religion.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{f.religion.name}</span>
              <span class="faith-share">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if langs.length > 0}
    <section class="faith-block" data-testid="inspector-languages" aria-labelledby="inspector-languages-heading">
      <h3 class="block-heading" id="inspector-languages-heading">
        <span class="material-symbols-outlined" aria-hidden="true">translate</span>
        <span>Languages</span>
      </h3>
      <div class="faith-bar" aria-hidden="true">
        {#each langs as entry (entry.language.id)}
          <span
            class="faith-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.language.colorHex}
            title="{entry.language.name}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="faith-list">
        {#each langs as entry (entry.language.id)}
          {@const pct = Math.round(entry.share * 100)}
          {@const langMeta = formatLanguageMeta(entry.language, store.summary?.languages ?? [])}
          {#if pct >= 1}
            <li class="faith-row">
              <span class="faith-dot" style:background={entry.language.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.language.name}</span>
              {#if langMeta}
                <span class="faith-meta">{langMeta}</span>
              {/if}
              <span class="faith-share">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if townCultures.length > 0}
    <section class="faith-block" data-testid="inspector-cultures" aria-labelledby="inspector-cultures-heading">
      <h3 class="block-heading" id="inspector-cultures-heading">
        <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
        <span>Cultures</span>
      </h3>
      <div class="faith-bar" aria-hidden="true">
        {#each townCultures as entry (entry.culture.id)}
          <span
            class="faith-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.culture.colorHex}
            title="{entry.culture.name}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="faith-list">
        {#each townCultures as entry (entry.culture.id)}
          {@const pct = Math.round(entry.share * 100)}
          {#if pct >= 1}
            <li class="faith-row">
              <span class="faith-swatch" style:background={entry.culture.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.culture.name}</span>
              <span class="faith-share">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  <div class="form-line" data-testid="settlement-physical-form">{view.formatPhysicalForm(s)}</div>

  {#if s.wards.length > 0}
    <div class="compact-group">
      <span id="inspector-wards-label" class="material-symbols-outlined group-label" title="Wards" aria-label="Wards">
        holiday_village
      </span>
      <ul class="item-chips" aria-labelledby="inspector-wards-label" data-testid="inspector-wards">
        {#each s.wards as ward (ward.id)}
          <li>
            <button
              type="button"
              class="item-chip"
              onmouseenter={() => onHoverWard?.({ settlementId: s.id, wardId: ward.id })}
              onmouseleave={() => onHoverWard?.(null)}
              onfocus={() => onHoverWard?.({ settlementId: s.id, wardId: ward.id })}
              onblur={() => onHoverWard?.(null)}
              onclick={() => store.goToCityItem(s.id, { kind: 'ward', wardId: ward.id })}
            >
              {ward.name} <span class="chip-note">· {formatSlugLabel(ward.landUse)}</span>
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if institutions.length > 0 || s.architecture?.layeringMode === 'reoccupied-ruin'}
    <div class="compact-group">
      <span
        id="inspector-institutions-label"
        class="material-symbols-outlined group-label"
        title="Institutions"
        aria-label="Institutions"
      >
        account_balance
      </span>
      <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
        {#each institutions as inst (inst.id)}
          <li>
            <button
              type="button"
              class="item-chip"
              onclick={() =>
                store.goToCityItem(s.id, {
                  kind: 'landmark',
                  institutionId: inst.id,
                  wardId: inst.anchoredWardId,
                })}
            >
              {view.institutionChipLabel(inst, s)}
            </button>
          </li>
        {/each}
        {#if s.architecture?.layeringMode === 'reoccupied-ruin'}
          <li>
            <button
              type="button"
              class="item-chip"
              data-testid="settlement-ruin-jump"
              onclick={() =>
                store.goToCityItem(s.id, { kind: 'landmark', institutionId: 'ruin-1' })}
            >
              {view.ruinChipLabel(s)}
            </button>
          </li>
        {/if}
      </ul>
    </div>
  {/if}
</div>
<InspectorTerrainFooter
  biome={hit.biome}
  showBiomeRow={true}
  elevationMeters={hit.elevationMeters}
  tempMeanC={hit.tempMeanC}
  precipMm={hit.precipMm}
  seismicHazard={hit.seismicHazard}
  distanceUnit={store.distanceUnit}
  tempUnit={store.tempUnit}
/>

<style>
  @import './SettlementInspectorBody.css';
</style>
