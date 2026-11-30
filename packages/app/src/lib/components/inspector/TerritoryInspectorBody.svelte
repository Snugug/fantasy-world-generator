<script lang="ts">
  import { STRATA_ORDER, type BreadcrumbItem, type TerritoryViewModel } from '../../inspector/inspector-model.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import InspectorBreadcrumbs from './InspectorBreadcrumbs.svelte';
  import InspectorTerrainFooter from './InspectorTerrainFooter.svelte';

  let {
    store,
    model,
    onNavigateBreadcrumb,
  }: {
    store: WorldStudioStore;
    model: TerritoryViewModel;
    onNavigateBreadcrumb: (target: BreadcrumbItem['target']) => void;
  } = $props();

  const maxShare = $derived(
    Math.max(0.01, ...STRATA_ORDER.map((st) => model.wealthShares[st.id] ?? 0)),
  );
</script>

{#if model.breadcrumbs.length > 0}
  <InspectorBreadcrumbs items={model.breadcrumbs} onNavigate={onNavigateBreadcrumb} />
{/if}

<div
  class="territory-body tabular"
  data-testid={model.kind === 'realm' ? 'inspector-realm' : 'inspector-territory'}
  data-territory-kind={model.kind}
>
  <div class="fact-row">
    {#if model.seat}
      <button
        type="button"
        class="seat-link"
        title={model.seat.role}
        data-testid="inspector-territory-seat"
        onclick={() => store.goToSettlement(model.seat!.id)}
      >
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">
          {model.seat.role === 'Capital' ? 'castle' : model.seat.role === 'Provincial seat' ? 'fort' : 'gate'}
        </span>
        <span class="visually-hidden">{model.seat.role}: </span>
        <span>{model.seat.name}</span>
      </button>
    {/if}
    <span class="metric-item" title="Total population">
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
      <span class="visually-hidden">Population: </span>
      <span>{model.population.toLocaleString('en-US')}</span>
    </span>
    <span class="metric-item" title="Settlements">
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">holiday_village</span>
      <span class="visually-hidden">Settlements: </span>
      <span>{model.settlementCount.toLocaleString('en-US')}</span>
    </span>
    {#if model.subdivisionCount !== null && model.subdivisionLabel}
      <span
        class="metric-item"
        title={model.subdivisionLabel}
        data-testid="inspector-realm-provinces"
      >
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">grid_view</span>
        <span class="visually-hidden">{model.subdivisionLabel}: </span>
        <span>{model.subdivisionCount.toLocaleString('en-US')}</span>
      </span>
    {/if}
  </div>

  {#if model.primaryLanguage || model.primaryReligion || model.dominantCulture}
    <div class="identity-dots" data-testid="inspector-territory-identity">
      {#if model.primaryLanguage}
        <span
          class="identity-item"
          title={model.primaryLanguageDeFacto ? 'De facto language' : 'Language'}
          data-testid="inspector-realm-languages"
        >
          <span class="material-symbols-outlined metric-icon" aria-hidden="true">translate</span>
          <span class="visually-hidden">Language: </span>
          <span class="dot" style:background={model.primaryLanguage.colorHex} aria-hidden="true"></span>
          <span>{model.primaryLanguage.name}</span>
        </span>
      {/if}
      {#if model.primaryReligion}
        <span class="identity-item" title="Primary religion" data-testid="inspector-realm-religion">
          <span class="material-symbols-outlined metric-icon" aria-hidden="true">flare</span>
          <span class="visually-hidden">Religion: </span>
          <span class="dot" style:background={model.primaryReligion.colorHex} aria-hidden="true"></span>
          <span>{model.primaryReligion.name}</span>
        </span>
      {/if}
      {#if model.dominantCulture}
        <span class="identity-item" title="Dominant culture" data-testid="inspector-realm-culture">
          <span class="material-symbols-outlined metric-icon" aria-hidden="true">diversity_2</span>
          <span class="visually-hidden">Dominant culture: </span>
          <span class="dot" style:background={model.dominantCulture.colorHex} aria-hidden="true"></span>
          <span>{model.dominantCulture.name}</span>
        </span>
      {/if}
    </div>
  {/if}

  <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="territory-wealth-label">
    <h3 class="figure-title" id="territory-wealth-label">{model.wealthSummary}</h3>
    <ol class="strata">
      {#each STRATA_ORDER as stratum (stratum.id)}
        {@const share = model.wealthShares[stratum.id] ?? 0}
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
  </section>

  {#if model.religions.length > 0}
    <section class="share-block" data-testid="inspector-religions" aria-labelledby="territory-religions-heading">
      <h3 class="block-heading" id="territory-religions-heading">
        <span class="material-symbols-outlined" aria-hidden="true">flare</span>
        <span>Religions</span>
      </h3>
      <div class="share-bar" aria-hidden="true">
        {#each model.religions as entry (entry.religion.id)}
          <span
            class="share-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.religion.colorHex}
            title="{entry.religion.name}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="share-list">
        {#each model.religions as entry (entry.religion.id)}
          {@const pct = Math.round(entry.share * 100)}
          {#if pct >= 1}
            <li class="share-row">
              <span class="dot" style:background={entry.religion.colorHex} aria-hidden="true"></span>
              <span class="share-name">{entry.religion.name}</span>
              <span class="share-pct">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if model.languages.length > 0}
    <section class="share-block" data-testid="inspector-languages" aria-labelledby="territory-languages-heading">
      <h3 class="block-heading" id="territory-languages-heading">
        <span class="material-symbols-outlined" aria-hidden="true">translate</span>
        <span>Languages</span>
      </h3>
      <div class="share-bar" aria-hidden="true">
        {#each model.languages as entry (entry.language.id)}
          <span
            class="share-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.language.colorHex}
            title="{entry.language.name}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="share-list">
        {#each model.languages as entry (entry.language.id)}
          {@const pct = Math.round(entry.share * 100)}
          {#if pct >= 1}
            <li class="share-row">
              <span class="dot" style:background={entry.language.colorHex} aria-hidden="true"></span>
              <span class="share-name">{entry.language.name}</span>
              <span class="share-pct">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if model.cultures.length > 0}
    <section class="share-block" data-testid="inspector-cultures" aria-labelledby="territory-cultures-heading">
      <h3 class="block-heading" id="territory-cultures-heading">
        <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
        <span>Cultures</span>
      </h3>
      <div class="share-bar" aria-hidden="true">
        {#each model.cultures as entry (entry.culture.id)}
          <span
            class="share-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.culture.colorHex}
            title="{entry.culture.name}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="share-list">
        {#each model.cultures as entry (entry.culture.id)}
          {@const pct = Math.round(entry.share * 100)}
          {#if pct >= 1}
            <li class="share-row">
              <span class="swatch" style:background={entry.culture.colorHex} aria-hidden="true"></span>
              <span class="share-name">{entry.culture.name}</span>
              <span class="share-pct">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if model.biomes.length > 0}
    <section class="share-block" data-testid="inspector-territory-biomes" aria-labelledby="territory-biomes-heading">
      <h3 class="block-heading" id="territory-biomes-heading">
        <span class="material-symbols-outlined" aria-hidden="true">landscape</span>
        <span>Biomes</span>
      </h3>
      <div class="share-bar" aria-hidden="true">
        {#each model.biomes as entry (entry.biome)}
          <span
            class="share-bar-seg"
            style:flex-grow={entry.share}
            style:background={entry.colorHex}
            title="{entry.label}: {Math.round(entry.share * 100)}%"
          ></span>
        {/each}
      </div>
      <ul class="share-list">
        {#each model.biomes as entry (entry.biome)}
          {@const pct = Math.round(entry.share * 100)}
          {#if pct >= 1}
            <li class="share-row">
              <span class="dot" style:background={entry.colorHex} aria-hidden="true"></span>
              <span class="share-name">{entry.label}</span>
              <span class="share-pct">{pct}%</span>
            </li>
          {/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if model.majorLandmarks.length > 0}
    <div class="compact-group" data-testid="inspector-territory-landmarks">
      <span class="material-symbols-outlined group-label" aria-hidden="true">account_balance</span>
      <ul class="item-chips" aria-label="Major landmarks">
        {#each model.majorLandmarks as lm (lm.kind === 'institution' ? `inst-${lm.settlementId}-${lm.institutionId}` : lm.kind === 'volcano' ? `volc-${lm.volcanoId}` : `nat-${lm.landmarkId}`)}
          <li>
            {#if lm.kind === 'institution'}
              {@const showCityNote = !lm.label.toLowerCase().includes(lm.settlementName.toLowerCase())}
              <button
                type="button"
                class="item-chip"
                onclick={() =>
                  store.goToCityItem(lm.settlementId, {
                    kind: 'landmark',
                    institutionId: lm.institutionId,
                  })}
              >
                {lm.label}{#if showCityNote}{' '}<span class="chip-note">· {lm.settlementName}</span>{/if}
              </button>
            {:else if lm.kind === 'volcano'}
              <button
                type="button"
                class="item-chip with-sign"
                onclick={() => store.goToVolcano(lm.volcanoId)}
              >
                {#if lm.sacred}
                  <span class="material-symbols-outlined chip-icon sacred-flare" aria-hidden="true" title="Sacred landmark">flare</span>
                  <span class="visually-hidden">Sacred </span>
                {/if}
                <span class="material-symbols-outlined chip-icon" aria-hidden="true">volcano</span>
                <span>{lm.label}</span>
              </button>
            {:else}
              {@const isLake = lm.naturalKind === 'lake'}
              {@const isPeak = lm.naturalKind === 'peak'}
              <button
                type="button"
                class="item-chip with-sign"
                onclick={() => store.goToNaturalLandmark(lm.landmarkId)}
              >
                {#if lm.sacred}
                  <span class="material-symbols-outlined chip-icon sacred-flare" aria-hidden="true" title="Sacred landmark">flare</span>
                  {#if !lm.label.toLowerCase().startsWith('sacred ')}
                    <span class="visually-hidden">Sacred </span>
                  {/if}
                {/if}
                {#if isLake}
                  <span class="material-symbols-outlined chip-icon" aria-hidden="true">waves</span>
                {:else if isPeak}
                  <span class="material-symbols-outlined chip-icon" aria-hidden="true">landscape</span>
                {:else}
                  <span class="material-symbols-outlined chip-icon" aria-hidden="true">forest</span>
                {/if}
                <span>{lm.label}</span>
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

{#if model.geography}
  <InspectorTerrainFooter
    showBiomeRow={false}
    minElevM={model.geography.minElevM}
    maxElevM={model.geography.maxElevM}
    minTempC={model.geography.minTempC}
    maxTempC={model.geography.maxTempC}
    precipMm={model.geography.meanPrecipMm}
    distanceUnit={store.distanceUnit}
    tempUnit={store.tempUnit}
  />
{/if}

<style>
  .territory-body {
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
  }

  .fact-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--inspector-gap, 0.5rem) var(--space-lg, 1rem);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: var(--inspector-row-gap, 0.25rem);
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  .seat-link {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0;
    border: 0;
    background: transparent;
    font: inherit;
    color: var(--text-primary);
    font-weight: 500;
    cursor: pointer;
  }

  .seat-link:hover {
    color: var(--accent-brass-strong);
    text-decoration: underline;
    text-underline-offset: 0.25rem;
  }

  .seat-link:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 2px;
    border-radius: 2px;
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .identity-dots {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    font-size: 0.75rem;
  }

  .identity-item {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--text-primary);
  }

  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .swatch {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 2px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    flex-shrink: 0;
  }

  .figure-block {
    display: grid;
    gap: var(--inspector-row-gap, 0.25rem);
  }

  .figure-title {
    margin: 0;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .strata {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 0.25rem;
  }

  .strata li {
    display: grid;
    justify-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .stratum-plot {
    width: 100%;
    height: 5.25rem;
    padding: 0 0.25rem;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
    border-bottom: 1px solid var(--text-secondary);
  }

  .stratum-share {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.1;
    color: var(--text-primary);
  }

  .stratum-bar {
    width: 100%;
    max-height: 3.5rem;
    flex: 0 0 auto;
    border-radius: 2px 2px 0 0;
  }

  .stratum-label {
    color: var(--text-secondary);
    font-size: 0.75rem;
    white-space: nowrap;
  }

  .ws-elite { background: #e5c67b; }
  .ws-affluent { background: #9fc08e; }
  .ws-modest { background: #6c93b8; }
  .ws-poor { background: #8e7968; }
  .ws-destitute { background: #594b47; }

  .share-block {
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
    padding: var(--inspector-gap, 0.5rem);
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 0.25rem;
  }

  .block-heading {
    margin: 0;
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap, 0.25rem);
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-secondary);
  }

  .block-heading .material-symbols-outlined {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .share-bar {
    width: 100%;
    height: 0.5rem;
    display: flex;
    border-radius: 3px;
    overflow: hidden;
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
  }

  .share-bar-seg {
    flex-basis: 0;
    min-width: 0;
  }

  .share-bar-seg + .share-bar-seg {
    box-shadow: inset 1px 0 0 rgba(0, 0, 0, 0.35);
  }

  .share-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--inspector-row-gap, 0.25rem);
  }

  .share-row {
    display: flex;
    align-items: center;
    gap: var(--inspector-row-gap, 0.25rem);
    min-width: 0;
    font-size: 0.75rem;
  }

  .share-name {
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .share-pct {
    margin-left: auto;
    font-family: var(--font-mono);
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .compact-group {
    font-size: 0.75rem;
    color: var(--text-secondary);
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: start;
    gap: var(--inspector-gap, 0.5rem);
  }

  .group-label {
    padding-top: var(--inspector-row-gap, 0.25rem);
    color: var(--accent-brass);
  }

  .item-chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--inspector-row-gap, 0.25rem);
  }

  .item-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: var(--inspector-row-gap, 0.25rem) var(--inspector-gap, 0.5rem);
    font: inherit;
    font-size: 0.75rem;
    text-align: start;
    cursor: pointer;
  }

  .item-chip:hover {
    border-color: var(--accent-brass);
  }

  .item-chip:focus-visible {
    outline: 2px solid var(--accent-brass-strong);
    outline-offset: 1px;
  }

  .item-chip.with-sign {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }

  .chip-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }

  .sacred-flare {
    color: var(--accent-brass-strong);
  }

  .chip-note {
    color: var(--text-secondary);
  }
</style>
