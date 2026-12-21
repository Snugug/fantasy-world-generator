<script lang="ts">
  import { resolveLandmarkPalimpsestStyle, type Religion, type Settlement } from '@fantasy-maps/core';
  import type { HitTestResult } from '../../renderer/hit-types.js';
  import { buildBreadcrumbs, formatBuildingHeightClass } from '../../inspector/inspector-model.js';
  import {
    formatArchitectureHeritage,
    formatSlugLabel,
    formatStyleLabel,
    formatWardCultureTag,
  } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  import type { FeatureInspectorView } from '../FeatureInspector.view.svelte.js';
  import InspectorBreadcrumbs from './InspectorBreadcrumbs.svelte';

  let {
    view,
    store,
    hit,
  }: {
    view: FeatureInspectorView;
    store: WorldStudioStore;
    hit: HitTestResult;
  } = $props();
</script>

{#snippet streetReligionBlock(rel: { label: string; religion: Religion | null }, s: Settlement)}
  {@const religion = rel.religion}
  {@const role = religion ? view.streetHolyRole(religion, s) : null}
  {@const supreme = religion?.deities[0]}
  {@const litLang = religion ? view.liturgicalLanguageFor(religion) : null}
  <div class="street-religion-section" data-testid="inspector-building-religion" aria-label="Religion">
    <div class="street-religion-row">
      <span class="material-symbols-outlined holy-icon" aria-hidden="true">flare</span>
      {#if religion}
        <span class="faith-dot" style:background={religion.colorHex} aria-hidden="true"></span>
      {/if}
      <span class="faith-name">{rel.label}</span>
      {#if role}
        <span class="holy-role">{role}</span>
      {/if}
    </div>
    {#if religion && (supreme || religion.tenets.length > 0 || (litLang && !s.languageShares?.[litLang.id]))}
      <dl class="religion-facts" data-testid="inspector-building-religion-details">
        {#if supreme}
          <div>
            <dt>{view.FIGURE_LABEL[supreme.kind]}</dt>
            <dd>{supreme.name}{supreme.epithet ? `, ${supreme.epithet}` : ''}</dd>
          </div>
        {/if}
        {#if religion.tenets.length > 0}
          <div>
            <dt>Tenets</dt>
            <dd>{religion.tenets.join(', ')}</dd>
          </div>
        {/if}
        {#if litLang && !s.languageShares?.[litLang.id]}
          <div data-testid="inspector-liturgical-language">
            <dt>Liturgical</dt>
            <dd>{litLang.name}</dd>
          </div>
        {/if}
      </dl>
    {/if}
  </div>
{/snippet}

{#if view.subject.kind === 'ward' && hit.settlement && view.resolvedWard}
  {@const s = hit.settlement}
  {@const resolvedWard = view.resolvedWard}
  {@const parents = view.resolveParents(hit, s)}
  {@const crumbs = buildBreadcrumbs({ ...parents, settlement: { id: s.id, name: s.name } })}
  {@const wardInsts = view.prioritizeInstitutions(
    s.institutions.filter((i) => i.anchoredWardId === resolvedWard.id),
  )}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
  <div class="street-focus-block" data-testid="inspector-street-focus">
    <div class="fact-row">
      <span class="metric-item" title="Land use">
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">category</span>
        <span class="visually-hidden">Land use: </span>
        <span>{formatSlugLabel(resolvedWard.landUse)}</span>
      </span>
      <span class="metric-item" title="Wealth">
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">toll</span>
        <span class="visually-hidden">Wealth: </span>
        <span>{formatSlugLabel(resolvedWard.wealth)}</span>
      </span>
      <span class="metric-item" title="Density">
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">groups</span>
        <span class="visually-hidden">Density: </span>
        <span>{formatSlugLabel(resolvedWard.density)}</span>
      </span>
      {#if resolvedWard.cultureTag}
        <span
          class="metric-item"
          data-testid="inspector-ward-culture-tag"
          title="Cultural heritage"
        >
          <span class="material-symbols-outlined metric-icon" aria-hidden="true">diversity_2</span>
          <span class="visually-hidden">Heritage: </span>
          <span>
            {formatWardCultureTag(
              resolvedWard.cultureTag,
              resolvedWard.cultureId,
              store.summary?.cultures ?? [],
            )}
          </span>
        </span>
      {/if}
    </div>
    {#if wardInsts.length > 0}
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
          {#each wardInsts as inst (inst.id)}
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
        </ul>
      </div>
    {/if}
  </div>
{:else if view.subject.kind === 'landmark' && hit.settlement && view.resolvedLandmark}
  {@const s = hit.settlement}
  {@const resolvedLandmark = view.resolvedLandmark}
  {@const resolvedWard = view.resolvedWard}
  {@const arch = s.architecture}
  {@const parents = view.resolveParents(hit, s)}
  {@const crumbs = buildBreadcrumbs({
    ...parents,
    settlement: { id: s.id, name: s.name },
    ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
  })}
  {@const precursor =
    arch?.substrateCultureId !== undefined
      ? (store.summary?.cultures ?? []).find((c) => c.id === arch.substrateCultureId)
      : undefined}
  {@const rawWardObj = resolvedWard ? s.wards.find((w) => w.id === resolvedWard.id) : undefined}
  {@const archLabel = !arch
    ? 'Vernacular'
    : resolvedLandmark.ruined
      ? (arch.substrateStyle
          ? formatStyleLabel(arch.substrateStyle)
          : formatArchitectureHeritage(arch, store.summary?.cultures ?? []))
      : formatStyleLabel(resolveLandmarkPalimpsestStyle(arch, resolvedLandmark.kind, rawWardObj))}
  {@const landmarkCraft = view.resolveUrbanCraftOutput(resolvedLandmark.kind, s)}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
  <div class="street-focus-block" data-testid="inspector-street-focus">
    {#if resolvedLandmark.ruined}
      <div class="ruin-pill" data-testid="inspector-ruin-badge">
        Ancient Ruin{precursor ? ` · ${precursor.name}` : ''}
      </div>
    {/if}
    {#if landmarkCraft}
      <div class="fact-row" data-testid="inspector-craft-output">
        <span class="metric-item" title={landmarkCraft.verb}>
          {#if landmarkCraft.verb === 'Sells'}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">storefront</span>
          {:else if landmarkCraft.verb === 'Stores'}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">inventory_2</span>
          {:else}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">handyman</span>
          {/if}
          <span>{landmarkCraft.verb}: {landmarkCraft.wares}</span>
        </span>
      </div>
    {/if}
    <dl class="kv-grid">
      <div>
        <dt>Scale</dt>
        <dd>{formatSlugLabel(resolvedLandmark.scale)}</dd>
      </div>
      <div>
        <dt>Architecture</dt>
        <dd>{archLabel}</dd>
      </div>
    </dl>
    {#if view.streetReligion}
      {@render streetReligionBlock(view.streetReligion, s)}
    {/if}
  </div>
{:else if view.subject.kind === 'building' && hit.settlement && hit.building}
  {@const s = hit.settlement}
  {@const b = hit.building}
  {@const resolvedWard = view.resolvedWard}
  {@const parents = view.resolveParents(hit, s)}
  {@const crumbs = buildBreadcrumbs({
    ...parents,
    settlement: { id: s.id, name: s.name },
    ward: resolvedWard ? { id: resolvedWard.id, name: resolvedWard.name } : null,
  })}
  {@const buildingCraft = !hit.periUrbanKind && !hit.periUrbanGood ? view.resolveUrbanCraftOutput(b.kind, s) : null}
  <InspectorBreadcrumbs items={crumbs} onNavigate={view.navigateBreadcrumb} />
  <div class="street-focus-block" data-testid="inspector-street-focus">
    {#if buildingCraft}
      <div class="fact-row" data-testid="inspector-craft-output">
        <span class="metric-item" title={buildingCraft.verb}>
          {#if buildingCraft.verb === 'Sells'}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">storefront</span>
          {:else if buildingCraft.verb === 'Stores'}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">inventory_2</span>
          {:else}
            <span class="material-symbols-outlined metric-icon" aria-hidden="true">handyman</span>
          {/if}
          <span>{buildingCraft.verb}: {buildingCraft.wares}</span>
        </span>
      </div>
    {/if}
    <dl class="kv-grid">
      <div>
        <dt>Height</dt>
        <dd>{formatBuildingHeightClass(b.heightClass)}</dd>
      </div>
      <div>
        <dt>Architecture</dt>
        <dd>{s.architecture ? formatArchitectureHeritage(s.architecture, store.summary?.cultures ?? []) : 'Vernacular'}</dd>
      </div>
      {#if resolvedWard}
        <div>
          <dt>Land use</dt>
          <dd>{formatSlugLabel(resolvedWard.landUse)}</dd>
        </div>
      {/if}
    </dl>
    {#if view.streetReligion}
      {@render streetReligionBlock(view.streetReligion, s)}
    {/if}
  </div>
{/if}

<style>
  @import './StreetInspectorBody.css';
</style>
