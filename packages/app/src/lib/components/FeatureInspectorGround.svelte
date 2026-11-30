<script lang="ts">
  import { formatElevation, formatLanguageMeta, formatPrecipitation, formatSlugLabel, formatSubstrateSummary, formatTemperature } from '../studioHelpers.js';
  import AirshipIcon from './AirshipIcon.svelte';
  import type { FeatureInspectorView, FeatureInspectorProps } from './FeatureInspector.view.svelte.js';

  let { view, hit, store }: { view: FeatureInspectorView; hit: NonNullable<FeatureInspectorProps['hit']>; store: FeatureInspectorProps['store'] } = $props();
  const showRiver = $derived(Boolean(hit.river));
  const showRoute = $derived(Boolean(hit.route && view.isRouteOverlayActive(hit.route)));
</script>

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

<style>
  @import './FeatureInspectorGround.styles.1.css';
  @import './FeatureInspectorGround.styles.2.css';
</style>

