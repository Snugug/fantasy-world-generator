<script lang="ts">
  import { resolveInstitutionLabel, resolveLandmarkPalimpsestStyle, resolveSettlementScaleBand, type SettlementArchitecture } from '@fantasy-maps/core';
  import { formatArchitectureHeritage, formatLanguageMeta, formatSlugLabel, formatWardCultureTag } from '../studioHelpers.js';
  import { townCharacter, townSummary, townTrade, wealthBucket } from '../town-standing.js';
  import type { FeatureInspectorView, FeatureInspectorProps } from './FeatureInspector.view.svelte.js';

  let { view, hit, store }: { view: FeatureInspectorView; hit: NonNullable<FeatureInspectorProps['hit']>; store: FeatureInspectorProps['store'] } = $props();
  const holyStatus = $derived(hit.settlement ? view.holyStatusFor(hit.settlement) : null);
  const streetHolyStatus = $derived(view.streetReligion?.religion && holyStatus && view.streetReligion.religion.id === holyStatus.religion.id
        ? holyStatus
        : null);
</script>

{#if hit.settlement}
  {@const s = hit.settlement}
  {@const settlementPolity =
    hit.polity ?? store.summary?.polities.find((p) => p.id === s.polityId) ?? null}
  {@const allCultures = store.summary?.cultures ?? []}
  {@const settlementProvince =
    hit.province ??
    (s.provinceId
      ? (store.summary?.provinces ?? []).find((p) => p.id === s.provinceId) ?? null
      : null)}
  {@const settlementMunicipality =
    hit.municipality ??
    (s.municipalityId
      ? (store.summary?.municipalities ?? []).find((m) => m.id === s.municipalityId) ?? null
      : null)}
  {@const settlementCulture =
    hit.culture ?? allCultures.find((c) => c.id === s.cultureId) ?? null}
  {@const settlementArch: SettlementArchitecture = s.architecture ?? {
    primaryStyle: settlementCulture?.architecturalStyle ?? 'medieval-european',
    layeringMode: 'native',
  }}
  {@const archHeritageLabel = formatArchitectureHeritage(settlementArch, allCultures)}
  {@const settlementCultures = view.sortedSettlementCultures(s)}
  {@const topInstitutions = view.prioritizeInstitutions(s.institutions)}
  {@const tier = view.TIER[s.administrativeTier]}
  {@const bucket = wealthBucket(s.economy.prosperity, view.worldProsperity)}
  {@const trade = townTrade(s.economy.surplusDeficit, 5)}
  {@const character = townCharacter(s.economy.sectors, resolveSettlementScaleBand(s.population, s.administrativeTier))}
  {@const maxShare = Math.max(0.01, ...view.STRATA.map((st) => s.economy.wealthShares[st.id] ?? 0))}
  {@const faiths = view.sortedSettlementFaiths(s)}
  {@const spokenLanguages = view.sortedSettlementLanguages(s)}
  {@const allLanguages = store.summary?.languages ?? []}
  <div class="settlement-card tabular" class:leads={view.subject.kind === 'settlement'} data-testid="inspector-settlement">
    {#if view.subject.kind !== 'settlement'}
      <div class="settlement-header">
        <div class="settlement-title-group">
          <span class="material-symbols-outlined city-icon" title={tier.label} aria-hidden="true">{tier.icon}</span>
          <span class="settlement-name">{s.name}<span class="visually-hidden">, {tier.label}</span></span>
        </div>
      </div>
    {/if}
    <div class="fact-row tabular">
      <abbr class="metric-chip" title="Population">
        <span class="material-symbols-outlined" aria-hidden="true">groups</span>
        <span>{s.population.toLocaleString('en-US')}<span class="visually-hidden"> people</span></span>
      </abbr>
    </div>

    <div class="fact-row" data-testid="settlement-culture-style">
      <abbr class="metric-chip" data-testid="settlement-architecture" title="Architectural style">
        <span class="material-symbols-outlined" aria-hidden="true">architecture</span>
        <span><span class="visually-hidden">Architectural style: </span>{archHeritageLabel}</span>
      </abbr>
    </div>

    {#if settlementArch.layeringMode === 'reoccupied-ruin'}
      <div class="fact-row">
        <button
          type="button"
          class="item-chip with-sign"
          data-testid="settlement-ruin-jump"
          title="Jump to ancient precursor ruins on the map"
          onclick={() =>
            store.goToCityItem(s.id, {
              kind: 'landmark',
              institutionId: 'ruin-1',
              wardId: s.wards[0]?.id,
            })}
        >
          <span class="material-symbols-outlined" aria-hidden="true">castle</span>
          <span>Ruined Sanctuary</span>
        </button>
      </div>
    {/if}

    {#if settlementPolity && !hit.polity}
      <div class="settlement-polity">
        Realm: <span class="polity-name">{settlementPolity.name}</span>
      </div>
    {/if}

    {#if settlementProvince || settlementMunicipality}
      <div class="subdivision-lines">
        {#if settlementProvince}
          <div class="subdivision-row" data-testid="inspector-province">
            <span class="polity-dot" style:background-color={settlementProvince.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{settlementProvince.fullName}</span>
            {#if settlementProvince.seatSettlementId === s.id}
              <span class="subdivision-role">Seat</span>
            {/if}
          </div>
        {/if}
        {#if settlementMunicipality}
          <div class="subdivision-row" data-testid="inspector-municipality">
            <span class="polity-dot" style:background-color={settlementMunicipality.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{settlementMunicipality.fullName}</span>
            {#if settlementMunicipality.seatSettlementId === s.id}
              <span class="subdivision-role">Seat</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}


    <section class="figure-block" data-testid="inspector-wealth" aria-labelledby="inspector-wealth-label">
      <h3 class="figure-title" id="inspector-wealth-label" title="How rich the town is per person, against the other towns of this world">
        <span data-testid="inspector-character">{townSummary(bucket, character)}</span>
      </h3>
      <ol class="strata">
        {#each view.STRATA as stratum (stratum.id)}
          {@const share = s.economy.wealthShares[stratum.id] ?? 0}
          <li>
            <span class="stratum-plot">
              <span class="stratum-share">{Math.round(share * 100)}%</span>
              <span class="stratum-bar ws-{stratum.id}" style:height="{Math.max(0.125, (share / maxShare) * 4).toFixed(3)}rem"></span>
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
        {#if holyStatus && !streetHolyStatus}
          {@const supreme = holyStatus.religion.deities[0]}
          {@const litLang = view.liturgicalLanguageFor(holyStatus.religion)}
          {@const showLiturgical = Boolean(litLang && litLang.id !== spokenLanguages[0]?.language.id)}
          <div class="holy-callout" data-testid="inspector-holy-site">
            <div class="holy-head">
              <span class="material-symbols-outlined holy-icon" aria-hidden="true">account_balance</span>
              <span class="holy-role">{holyStatus.role} · {holyStatus.religion.name}</span>
            </div>
            {#if supreme || holyStatus.religion.tenets.length > 0 || showLiturgical}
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
                {#if showLiturgical && litLang}
                  <div data-testid="inspector-liturgical-language">
                    <dt>Liturgy</dt>
                    <dd>{litLang.name}</dd>
                  </div>
                {/if}
              </dl>
            {/if}
          </div>
        {/if}
        <div class="faith-bar" aria-hidden="true">
          {#each faiths as entry (entry.religion.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.religion.colorHex}
              title="{entry.religion.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
        </div>
        <ul class="faith-list">
          {#each faiths as entry (entry.religion.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.religion.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.religion.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if spokenLanguages.length > 0}
      <section class="faith-block" data-testid="inspector-languages" aria-labelledby="inspector-languages-heading">
        <h3 class="block-heading" id="inspector-languages-heading">
          <span class="material-symbols-outlined" aria-hidden="true">translate</span>
          <span>Languages</span>
        </h3>
        <div class="faith-bar" aria-hidden="true">
          {#each spokenLanguages as entry (entry.language.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.language.colorHex}
              title="{entry.language.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
        </div>
        <ul class="faith-list">
          {#each spokenLanguages as entry (entry.language.id)}
            {@const langMeta = formatLanguageMeta(entry.language, allLanguages)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.language.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.language.name}</span>
              {#if langMeta}
                <span class="faith-meta">{langMeta}</span>
              {/if}
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if settlementCultures.length > 0}
      <section class="faith-block" data-testid="inspector-cultures" aria-labelledby="inspector-cultures-heading">
        <h3 class="block-heading" id="inspector-cultures-heading">
          <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
          <span>Cultures</span>
        </h3>
        <div class="faith-bar" aria-hidden="true">
          {#each settlementCultures as entry (entry.culture.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.culture.colorHex}
              title="{entry.culture.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
        </div>
        <ul class="faith-list">
          {#each settlementCultures as entry (entry.culture.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.culture.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.culture.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <div class="form-line" data-testid="settlement-physical-form">
      {view.formatPhysicalForm(s)}
    </div>

    {#if s.wards.length > 0}
      <div class="compact-group">
        <span class="group-label" id="inspector-wards-label" title="Wards">
          <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
          <span class="visually-hidden">Wards</span>
        </span>
        <ul class="item-chips" aria-labelledby="inspector-wards-label" data-testid="inspector-wards">
          {#each s.wards as w (w.id)}
            {@const wTag = w.cultureTag ? formatWardCultureTag(w.cultureTag, w.cultureId, allCultures) : null}
            <li>
              <button
                type="button"
                class="item-chip"
                title={wTag ? `${formatSlugLabel(w.landUse)} · ${wTag}` : formatSlugLabel(w.landUse)}
                onclick={() => store.goToCityItem(s.id, { kind: 'ward', wardId: w.id })}
              >
                {w.name}<span class="visually-hidden">, {formatSlugLabel(w.landUse)}{wTag ? `, ${wTag}` : ''}</span>
              </button>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if topInstitutions.length > 0}
      <div class="compact-group">
        <span class="group-label" id="inspector-institutions-label" title="Institutions">
          <span class="material-symbols-outlined" aria-hidden="true">account_balance</span>
          <span class="visually-hidden">Institutions</span>
        </span>
        <ul class="item-chips" aria-labelledby="inspector-institutions-label" data-testid="inspector-institutions">
          {#each topInstitutions as inst (inst.id)}
            {@const instWard = s.wards.find((w) => w.id === inst.anchoredWardId)}
            {@const instStyle = resolveLandmarkPalimpsestStyle(settlementArch, inst.kind, instWard)}
            <li>
              <button
                type="button"
                class="item-chip"
                onclick={() => store.goToCityItem(s.id, { kind: 'landmark', institutionId: inst.id, wardId: inst.anchoredWardId })}
              >
                {resolveInstitutionLabel(inst.kind, instStyle, inst.scale)}{inst.tag ? ` (${inst.tag})` : ''}
              </button>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  </div>
{/if}

<style>
  @import './FeatureInspectorSettlement.styles.1.css';
  @import './FeatureInspectorSettlement.styles.2.css';
  @import './FeatureInspectorSettlement.styles.3.css';
  @import './FeatureInspectorSettlement.styles.4.css';
</style>

