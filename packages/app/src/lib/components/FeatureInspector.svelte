<script lang="ts">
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
    {@const showRiver = Boolean(hit.river)}
    {@const showRoute = Boolean(hit.route && view.isRouteOverlayActive(hit.route))}
    <!-- First the thing inspected, then the ground it stands on. -->
    {#if view.subject.kind === 'realm' && view.realm}
      <div class="fact-row tabular" data-testid="inspector-realm">
        {#if view.realm.capital}
          <abbr class="metric-chip" title="Capital">
            <span class="material-symbols-outlined" aria-hidden="true">castle</span>
            <span><span class="visually-hidden">Capital: </span>{view.realm.capital}</span>
          </abbr>
        {/if}
        {#if view.realm.provinces > 0}
          <abbr class="metric-chip" title="Provinces" data-testid="inspector-realm-provinces">
            <span class="material-symbols-outlined" aria-hidden="true">grid_view</span>
            <span>{view.realm.provinces.toLocaleString('en-US')}<span class="visually-hidden"> {view.realm.provinces === 1 ? 'province' : 'provinces'}</span></span>
          </abbr>
        {/if}
        <abbr class="metric-chip" title="Settlements">
          <span class="material-symbols-outlined" aria-hidden="true">holiday_village</span>
          <span>{view.realm.settlements.toLocaleString('en-US')}<span class="visually-hidden"> settlements</span></span>
        </abbr>
        <abbr class="metric-chip" title="Population">
          <span class="material-symbols-outlined" aria-hidden="true">groups</span>
          <span>{view.realm.population.toLocaleString('en-US')}<span class="visually-hidden"> people</span></span>
        </abbr>
      </div>
      <div class="realm-language-row" data-testid="inspector-realm-languages">
        <span class="material-symbols-outlined realm-row-icon" title="Official languages" aria-hidden="true">translate</span>
        {#if view.realm.officialLanguages.length > 0}
          <span class="realm-inline-list">
            {#each view.realm.officialLanguages as lang, idx (lang.id)}
              <span class="realm-inline-item">
                <span class="faith-dot" style:background-color={lang.colorHex} aria-hidden="true"></span>
                <span class="faith-name">{lang.name}</span>
                {#if lang.status === 'liturgical'}
                  <span class="faith-meta">(Classical)</span>
                {/if}
              </span>
              {#if idx < view.realm.officialLanguages.length - 1}
                <span class="context-sep" aria-hidden="true">·</span>
              {/if}
            {/each}
          </span>
        {:else if view.realm.deFactoLanguage}
          <span class="realm-inline-item">
            <span class="faith-dot" style:background-color={view.realm.deFactoLanguage.colorHex} aria-hidden="true"></span>
            <span class="faith-meta">De facto:</span>
            <span class="faith-name">{view.realm.deFactoLanguage.name}</span>
          </span>
        {:else}
          <span class="faith-meta">No official language</span>
        {/if}
      </div>
      <div class="realm-faith-row" data-testid="inspector-realm-religion">
        <span class="material-symbols-outlined realm-row-icon" title="Official religions" aria-hidden="true">flare</span>
        {#if view.realm.officialReligions.length > 0}
          <span class="realm-inline-list">
            {#each view.realm.officialReligions as rel, idx (rel.id)}
              <span class="realm-inline-item">
                <span class="faith-dot" style:background-color={rel.colorHex} aria-hidden="true"></span>
                <span class="faith-name">{rel.name}</span>
              </span>
              {#if idx < view.realm.officialReligions.length - 1}
                <span class="context-sep" aria-hidden="true">·</span>
              {/if}
            {/each}
          </span>
        {:else}
          <span class="faith-meta">Secular / Pluralist</span>
        {/if}
      </div>
    {/if}
    {@const holyStatus = hit.settlement ? view.holyStatusFor(hit.settlement) : null}
    {@const streetHolyStatus =
      view.streetReligion?.religion && holyStatus && view.streetReligion.religion.id === holyStatus.religion.id
        ? holyStatus
        : null}
    {@const activeWard =
      hit.settlement && view.subject.kind === 'street'
        ? (hit.ward ??
          (view.subject.ward
            ? (hit.settlement.wards.find((w) => w.id === view.subject.ward?.id) ?? null)
            : null))
        : null}
    {@const activeWardTagLabel =
      activeWard?.cultureTag
        ? formatWardCultureTag(
            activeWard.cultureTag,
            activeWard.cultureId,
            store.summary?.cultures ?? [],
          )
        : null}
    {@const ruinedPrecursorCulture =
      hit.settlement?.architecture?.layeringMode === 'reoccupied-ruin' &&
      hit.settlement.architecture.substrateCultureId !== undefined
        ? (store.summary?.cultures ?? []).find(
            (c) => c.id === hit.settlement?.architecture?.substrateCultureId,
          ) ?? null
        : null}
    {@const isRuinedLandmarkHit = Boolean(hit.landmark?.ruined)}
    {@const craftSubjectKind =
      view.subject.kind === 'street' && !hit.periUrbanGood
        ? feature?.kind === 'landmark'
          ? feature.landmarkKind
          : hit.landmark
            ? hit.landmark.kind
            : (hit.building?.kind ?? null)
        : null}
    {@const urbanCraftOutput =
      hit.settlement && craftSubjectKind
        ? view.resolveUrbanCraftOutput(craftSubjectKind, hit.settlement)
        : null}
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

    <section class="ground" aria-label="The ground here">
    <div class="context-line">
      <span data-testid="inspector-biome" class="biome-tag">{formatSlugLabel(hit.biome)}</span>
      {#if hit.polity}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="polity-inline">
          <span
            class="polity-dot"
            style:background-color={hit.polity.colorHex}
            aria-hidden="true"
          ></span>
          <span class="polity-name">{hit.polity.name}</span>
        </span>
      {:else if hit.biome === 'ocean' || hit.biome === 'lake'}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Open Waters</span>
      {:else}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Unclaimed Frontier</span>
      {/if}
    </div>
    {#if !hit.settlement && hit.ruralLandUse && hit.ruralLandUse !== 'none'}
      {@const luSpec = view.ruralLandUseSpec(hit.ruralLandUse)}
      {#if luSpec}
        <div class="subdivision-lines ground-subdivisions" data-testid="inspector-rural-land-use">
          <div class="subdivision-row">
            <span class="polity-dot" style:background-color={luSpec.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{luSpec.label}</span>
          </div>
        </div>
      {/if}
    {/if}
    {#if !hit.settlement && (hit.province || hit.municipality)}
      <div class="subdivision-lines ground-subdivisions">
        {#if hit.province}
          <div class="subdivision-row" data-testid="inspector-ground-province">
            <span class="polity-dot" style:background-color={hit.province.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{hit.province.fullName}</span>
          </div>
        {/if}
        {#if hit.municipality}
          <div class="subdivision-row" data-testid="inspector-ground-municipality">
            <span class="polity-dot" style:background-color={hit.municipality.colorHex} aria-hidden="true"></span>
            <span class="subdivision-name">{hit.municipality.fullName}</span>
          </div>
        {/if}
      </div>
    {/if}
    {#if !hit.settlement && hit.religions.length > 0}
      {@const groundFaithSum = hit.religions.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundFaithRemainder = Math.max(0, 1 - groundFaithSum)}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-religion">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">flare</span>
          <span>Religions</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.religions as entry (entry.religion.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.religion.colorHex}
              title="{entry.religion.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundFaithRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundFaithRemainder}
              title="Other minor faiths ({Math.round(groundFaithRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.religions as entry (entry.religion.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.religion.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.religion.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if !hit.settlement && hit.languages.length > 0}
      {@const groundLangSum = hit.languages.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundLangRemainder = Math.max(0, 1 - groundLangSum)}
      {@const allLanguages = store.summary?.languages ?? []}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-languages">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">translate</span>
          <span>Languages</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.languages as entry (entry.language.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.language.colorHex}
              title="{entry.language.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundLangRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundLangRemainder}
              title="Other minor languages ({Math.round(groundLangRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.languages as entry (entry.language.id)}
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
      </div>
    {/if}
    {#if !hit.settlement && hit.cultures.length > 0}
      {@const groundCultureSum = hit.cultures.reduce((acc, entry) => acc + entry.share, 0)}
      {@const groundCultureRemainder = Math.max(0, 1 - groundCultureSum)}
      <div class="ground-faith-block tabular" data-testid="inspector-ground-cultures">
        <div class="block-heading">
          <span class="material-symbols-outlined" aria-hidden="true">diversity_2</span>
          <span>Cultures</span>
        </div>
        <div class="faith-bar compact" aria-hidden="true">
          {#each hit.cultures as entry (entry.culture.id)}
            <span
              class="faith-bar-seg"
              style:flex-grow={entry.share}
              style:background-color={entry.culture.colorHex}
              title="{entry.culture.name} ({Math.round(entry.share * 100)}%)"
            ></span>
          {/each}
          {#if groundCultureRemainder >= 0.02}
            <span
              class="faith-bar-seg faith-bar-other"
              style:flex-grow={groundCultureRemainder}
              title="Other minor cultures ({Math.round(groundCultureRemainder * 100)}%)"
            ></span>
          {/if}
        </div>
        <ul class="faith-list">
          {#each hit.cultures as entry (entry.culture.id)}
            <li class="faith-row">
              <span class="faith-swatch" style:background-color={entry.culture.colorHex} aria-hidden="true"></span>
              <span class="faith-name">{entry.culture.name}</span>
              <span class="faith-share">{Math.round(entry.share * 100)}%</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    {#if !hit.settlement && hit.substrateCulture}
      <p class="substrate-note" data-testid="inspector-ground-substrate">
        {formatSubstrateSummary(hit.substrateCulture)}
      </p>
    {/if}

    <div class="telemetry-row tabular">
      <abbr
        class="metric-chip"
        title="Elevation above sea level"
        data-testid="metric-elevation"
      >
        <span class="material-symbols-outlined" aria-hidden="true">elevation</span>
        <span>{formatElevation(hit.elevationMeters, store.distanceUnit)}</span>
      </abbr>

      <abbr
        class="metric-chip"
        title="Mean annual temperature"
        data-testid="metric-temperature"
      >
        <span class="material-symbols-outlined" aria-hidden="true">device_thermostat</span>
        <span>{formatTemperature(hit.tempMeanC, store.tempUnit)}</span>
      </abbr>

      <abbr
        class="metric-chip"
        title="Annual precipitation"
        data-testid="metric-precipitation"
      >
        <span class="material-symbols-outlined" aria-hidden="true">rainy</span>
        <span>{formatPrecipitation(hit.precipMm, store.distanceUnit)}</span>
      </abbr>

      {#if hit.seismicHazard > 0}
        <abbr
          class="metric-chip"
          title="Seismic hazard ({hit.tectonicPlateName ?? 'Tectonic zone'})"
          data-testid="metric-seismic"
        >
          <span class="material-symbols-outlined" aria-hidden="true">landscape</span>
          <span>Seismic: {formatSlugLabel(hit.seismicHazardLevel)}</span>
        </abbr>
      {/if}
    </div>

    <div class="linear-features-slot" data-testid="inspector-linear-slot">
      {#if showRiver || showRoute}
        {#if showRiver && hit.river}
          <span class="feature-badge" data-testid="inspector-river">
            <span class="material-symbols-outlined" aria-hidden="true">water</span>
            <span class="badge-label">{hit.river.name}</span>
          </span>
        {/if}
        {#if showRoute && hit.route}
          {@const rt = view.formatRouteSummary(hit.route, hit.routeServiceKinds, hit.routeHasExpress)}
          <span class="feature-badge" data-testid="inspector-route">
            {#if rt.icon === null}
              <AirshipIcon />
            {:else}
              <span class="material-symbols-outlined" aria-hidden="true">{rt.icon}</span>
            {/if}
            <span class="badge-label">{rt.label}</span>
          </span>
        {/if}
      {:else}
        <span class="landform-hint">
          <span class="material-symbols-outlined" aria-hidden="true">landscape</span>
          <span>{view.formatLandformHint(hit.biome, hit.elevationMeters)}</span>
        </span>
      {/if}
    </div>
    </section>
  {/if}
  </div>
  {#if view.dragReady}
    <button
      bind:this={view.handleEl}
      id="inspector-drag-handle"
      type="button"
      class="drag-handle-btn"
      class:dragging={view.dragging}
      data-testid="inspector-drag-handle"
      aria-label="Move inspector. Drag, use arrow keys, or press Enter for move options."
      aria-haspopup="menu"
      aria-expanded={view.moveMenuOpen ? 'true' : 'false'}
      title="Move inspector (drag, arrow keys, or click)"
      commandfor="inspector-move-menu"
      command="toggle-popover"
      onpointerdown={view.startPointerDrag}
      onpointermove={view.onPointerMove}
      onpointerup={view.endPointerDrag}
      onpointercancel={view.endPointerDrag}
      onlostpointercapture={view.endPointerDrag}
      ondblclick={view.onHandleDoubleClick}
      onclick={view.onHandleClick}
      onkeydown={view.onHandleKeyDown}
    ></button>
    <!-- Immediately after its trigger so browsers add no implicit aria-details -->
    <div
      bind:this={view.moveMenuEl}
      id="inspector-move-menu"
      class="studio-panel move-menu-popover"
      data-testid="inspector-move-menu"
      popover="auto"
      ontoggle={view.onMoveMenuToggle}
      oncommand={view.onMoveMenuCommand}
    >
      <!-- Nested focusgroup, not on the popover itself (native focusgroup infers menu role) -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        bind:this={view.moveMenuGroupEl}
        class="move-menu-group"
        focusgroup="menu nomemory"
        aria-labelledby="inspector-drag-handle"
        onkeydown={view.onMoveMenuKeyDown}
      >
        <button type="button" data-testid="inspector-move-up" onclick={() => view.runMenuStep('up')}>
          <span>Move up</span><span class="hint" aria-hidden="true">↑</span>
        </button>
        <button type="button" data-testid="inspector-move-down" onclick={() => view.runMenuStep('down')}>
          <span>Move down</span><span class="hint" aria-hidden="true">↓</span>
        </button>
        <button type="button" data-testid="inspector-move-left" onclick={() => view.runMenuStep('left')}>
          <span>Move left</span><span class="hint" aria-hidden="true">←</span>
        </button>
        <button type="button" data-testid="inspector-move-right" onclick={() => view.runMenuStep('right')}>
          <span>Move right</span><span class="hint" aria-hidden="true">→</span>
        </button>
        <hr />
        <button type="button" data-testid="inspector-dock-top" onclick={() => view.runMenuDock('top')}>
          <span>Dock top</span>
        </button>
        <button type="button" data-testid="inspector-dock-bottom" onclick={() => view.runMenuDock('bottom')}>
          <span>Dock bottom</span>
        </button>
        <button type="button" data-testid="inspector-dock-left" onclick={() => view.runMenuDock('left')}>
          <span>Dock left</span>
        </button>
        <button type="button" data-testid="inspector-dock-right" onclick={() => view.runMenuDock('right')}>
          <span>Dock right</span>
        </button>
        {#if view.repositioned}
          <hr />
          <button type="button" data-testid="inspector-reset-pos" onclick={view.runMenuReset}>
            <span>Reset position</span><span class="hint" aria-hidden="true">Home</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}
  <!-- Last in the tab order (after the body and its buttons), drawn in the header's corner. -->
  <button type="button" class="close-btn" data-testid="inspector-close" aria-label="Close" title="Close" onclick={onclose}>
    <span class="material-symbols-outlined" aria-hidden="true">close</span>
  </button>
</aside>

<style>
  @import './FeatureInspector.1.css';
  @import './FeatureInspector.2.css';
  @import './FeatureInspector.3.css';
  @import './FeatureInspector.4.css';
</style>
