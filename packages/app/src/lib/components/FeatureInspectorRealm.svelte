<script lang="ts">
  import type { FeatureInspectorView } from './FeatureInspector.view.svelte.js';

  let { view }: { view: FeatureInspectorView } = $props();
</script>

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

<style>
  @import './FeatureInspectorRealm.styles.css';
</style>

