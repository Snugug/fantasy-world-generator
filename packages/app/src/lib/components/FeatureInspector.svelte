<script lang="ts">
  import type { Institution, Route, Settlement } from '@fantasy-maps/core';
  import {
    BIOME_GUIDE_ENTRIES,
    formatElevation,
    formatPrecipitation,
    formatSlugLabel,
    formatTemperature,
    isOverlayChecked,
  } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import AirshipIcon from './AirshipIcon.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  const BIOME_SWATCH_BY_ID: Record<string, string> = Object.fromEntries(
    BIOME_GUIDE_ENTRIES.map((b) => [b.id, b.swatchHex]),
  );

  const FEATURED_INSTITUTION_KINDS = new Set<string>([
    'palace',
    'parliament',
    'rail-station',
    'skyport',
    'harbor',
    'park',
    'garden',
    'tavern',
    'inn',
    'university',
    'arcane-spire',
    'temple',
    'market',
    'guildhall',
  ]);

  function prioritizeInstitutions(list: readonly Institution[]): Institution[] {
    const scaleRank: Record<string, number> = {
      monumental: 4,
      major: 3,
      standard: 2,
      minor: 1,
    };
    return [...list].sort((a, b) => {
      const aFeat = FEATURED_INSTITUTION_KINDS.has(a.kind) ? 1 : 0;
      const bFeat = FEATURED_INSTITUTION_KINDS.has(b.kind) ? 1 : 0;
      if (aFeat !== bFeat) return bFeat - aFeat;
      return (scaleRank[b.scale] ?? 0) - (scaleRank[a.scale] ?? 0);
    });
  }

  function formatPhysicalForm(s: Settlement): string {
    const parts: string[] = [formatSlugLabel(s.physicalForm.wallTopology)];
    if (s.physicalForm.terrainFeatures.length > 0) {
      parts.push(s.physicalForm.terrainFeatures.map(formatSlugLabel).join(', '));
    }
    const water = s.physicalForm.waterFeatures ?? [];
    if (water.length > 0) {
      parts.push(water.map(formatSlugLabel).join(', '));
    }
    return parts.join(' · ');
  }

  function formatRouteSummary(route: Route): { icon: string | null; label: string } {
    const settlements = store.summary?.settlements ?? [];
    const fromName = settlements.find((s) => s.id === route.fromSettlementId)?.name;
    const toName = settlements.find((s) => s.id === route.toSettlementId)?.name;
    const endpoints = fromName && toName ? ` (${fromName} – ${toName})` : '';

    switch (route.medium) {
      case 'rail':
        return { icon: 'train', label: `Railway${endpoints}` };
      case 'airship':
        return { icon: null, label: `Airship Skyway${endpoints}` };
      case 'teleportation':
        return { icon: 'blur_circular', label: `Teleportation Link${endpoints}` };
      case 'sea':
        return { icon: 'sailing', label: `Sea Lane${endpoints}` };
      case 'river':
        return { icon: 'kayaking', label: `River Route${endpoints}` };
      default: {
        const surf = route.surface ? formatSlugLabel(route.surface) : 'Road';
        return { icon: 'route', label: `${surf}${endpoints}` };
      }
    }
  }

  function isRouteOverlayActive(route: Route): boolean {
    switch (route.medium) {
      case 'rail':
        return store.transportTech.rail && isOverlayChecked(store.activeStyle, 'trains');
      case 'airship':
        return store.transportTech.airship && isOverlayChecked(store.activeStyle, 'airships');
      case 'teleportation':
        return (
          store.transportTech.teleportation && isOverlayChecked(store.activeStyle, 'teleportation')
        );
      default:
        return isOverlayChecked(store.activeStyle, 'routes');
    }
  }
</script>

<aside
  data-testid="feature-inspector"
  aria-label="Hovered Location Telemetry"
  class="studio-panel studio-scroller inspector-card"
>
  {#if store.hoveredHit}
    {@const hit = store.hoveredHit}
    {@const showRiver = Boolean(hit.river)}
    {@const showRoute = Boolean(hit.route && isRouteOverlayActive(hit.route))}
    <div class="context-stack">
      <div class="context-row">
        {#if hit.polity}
          <span class="polity-inline">
            <span
              class="polity-dot"
              style:background-color={hit.polity.colorHex}
              aria-hidden="true"
            ></span>
            <span class="polity-name">{hit.polity.name}</span>
          </span>
        {:else if hit.biome === 'ocean' || hit.biome === 'lake'}
          <span class="polity-inline">
            <span class="polity-dot unclaimed-dot" aria-hidden="true"></span>
            <span class="unclaimed-label">Open Waters</span>
          </span>
        {:else}
          <span class="polity-inline">
            <span class="polity-dot unclaimed-dot" aria-hidden="true"></span>
            <span class="unclaimed-label">Unclaimed Frontier</span>
          </span>
        {/if}

        {#if showRoute && hit.route}
          {@const rt = formatRouteSummary(hit.route)}
          <span class="context-sep" aria-hidden="true">·</span>
          <span class="inline-feature" data-testid="inspector-route">
            {#if rt.icon === null}
              <AirshipIcon />
            {:else}
              <span class="material-symbols-outlined" aria-hidden="true">{rt.icon}</span>
            {/if}
            <span class="badge-label">{rt.label}</span>
          </span>
        {/if}
      </div>

      <div class="context-row">
        <span class="biome-inline">
          <span
            class="biome-swatch"
            style:background-color={BIOME_SWATCH_BY_ID[hit.biome] ?? '#74a26b'}
            aria-hidden="true"
          ></span>
          <span data-testid="inspector-biome" class="biome-tag">{formatSlugLabel(hit.biome)}</span>
        </span>

        {#if showRiver && hit.river}
          <span class="context-sep" aria-hidden="true">·</span>
          <span class="inline-feature" data-testid="inspector-river">
            <span class="material-symbols-outlined" aria-hidden="true">water</span>
            <span class="badge-label">{hit.river.name}</span>
          </span>
        {/if}
      </div>
    </div>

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
    </div>

    {#if hit.settlement}
      {@const s = hit.settlement}
      {@const settlementPolity =
        hit.polity ?? store.summary?.polities.find((p) => p.id === s.polityId) ?? null}
      {@const topInstitutions = prioritizeInstitutions(s.institutions)}
      <div class="settlement-card tabular" data-testid="inspector-settlement">
        <div class="settlement-header">
          <div class="settlement-title-group">
            <span class="material-symbols-outlined city-icon" aria-hidden="true">
              location_city
            </span>
            <span class="settlement-name">{s.name}</span>
            <span class="tier-pill">{formatSlugLabel(s.administrativeTier)}</span>
          </div>
          <span class="pop-label">{s.population.toLocaleString('en-US')} pop.</span>
        </div>

        {#if settlementPolity && !hit.polity}
          <div class="settlement-polity">
            Realm: <span class="polity-name">{settlementPolity.name}</span>
          </div>
        {/if}

        <div class="form-line" data-testid="settlement-physical-form">
          {formatPhysicalForm(s)}
        </div>

        <div class="wealth-row">
          <div class="wealth-bar" title="Wealth strata: Elite / Affluent / Modest / Poor / Destitute">
            <span
              class="ws-elite"
              style:width="{(s.economy.wealthShares.elite ?? 0) * 100}%"
            ></span>
            <span
              class="ws-affluent"
              style:width="{(s.economy.wealthShares.affluent ?? 0) * 100}%"
            ></span>
            <span
              class="ws-modest"
              style:width="{(s.economy.wealthShares.modest ?? 0) * 100}%"
            ></span>
            <span
              class="ws-poor"
              style:width="{(s.economy.wealthShares.poor ?? 0) * 100}%"
            ></span>
            <span
              class="ws-destitute"
              style:width="{(s.economy.wealthShares.destitute ?? 0) * 100}%"
            ></span>
          </div>
          <span class="prosperity-text">
            Prosperity {(s.economy.prosperity * 100).toFixed(0)}%
          </span>
        </div>

        {#if s.wards.length > 0}
          <div class="compact-group">
            <span class="group-label">Wards ({s.wards.length}):</span>
            <span class="group-items">
              {s.wards
                .slice(0, 4)
                .map((w) => `${w.name} (${formatSlugLabel(w.landUse)})`)
                .join(' · ')}{s.wards.length > 4 ? ` · +${s.wards.length - 4} more` : ''}
            </span>
          </div>
        {/if}

        {#if topInstitutions.length > 0}
          <div class="compact-group">
            <span class="group-label">Institutions ({s.institutions.length}):</span>
            <div class="inst-chips">
              {#each topInstitutions.slice(0, 6) as inst (inst.id)}
                <span class="inst-chip">
                  {formatSlugLabel(inst.kind)}{inst.tag ? ` (${inst.tag})` : ''}
                </span>
              {/each}
              {#if topInstitutions.length > 6}
                <span class="inst-chip more-chip">+{topInstitutions.length - 6}</span>
              {/if}
            </div>
          </div>
        {/if}
      </div>
    {/if}
  {:else}
    <div class="loading-telemetry">Charting regional telemetry…</div>
  {/if}
</aside>

<style>
  .inspector-card {
    pointer-events: auto;
    width: 100%;
    max-height: 17.5rem;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: 0.75rem;
    display: flex;
    flex-direction: column;
    font-size: 0.75rem;
    line-height: 1.35;
  }

  .inspector-card > * {
    flex-shrink: 0;
  }

  .context-stack {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .context-row {
    height: 1.25rem;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
    overflow: hidden;
    white-space: nowrap;
  }

  .polity-inline,
  .biome-inline {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    flex-shrink: 0;
    max-width: 100%;
  }

  .polity-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .unclaimed-dot {
    background: rgba(196, 188, 172, 0.28);
    border-color: rgba(196, 188, 172, 0.45);
  }

  .biome-swatch {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 2px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    flex-shrink: 0;
  }

  .polity-name {
    color: var(--accent-brass);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .unclaimed-label {
    color: var(--text-secondary);
    font-size: 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .biome-tag {
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .context-sep {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .inline-feature {
    min-width: 0;
    flex: 0 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
    overflow: hidden;
    white-space: nowrap;
  }

  .inline-feature .material-symbols-outlined,
  .inline-feature :global(.airship-icon) {
    color: var(--accent-sage);
    flex-shrink: 0;
  }

  .badge-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .telemetry-row {
    width: 100%;
    margin-top: 0.5rem;
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.5rem;
    display: grid;
    grid-template-columns: 6.25rem 5.5rem 1fr;
    align-items: center;
    overflow: hidden;
    white-space: nowrap;
  }

  abbr.metric-chip {
    justify-self: start;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    text-decoration: none;
    border: none;
    cursor: help;
    pointer-events: auto;
    font-variant-numeric: tabular-nums;
  }

  abbr.metric-chip .material-symbols-outlined {
    color: var(--accent-brass);
  }

  .settlement-card {
    margin-top: 0.5rem;
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.5rem;
    display: grid;
    gap: 0.5rem;
  }

  .settlement-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.5rem;
  }

  .settlement-title-group {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .city-icon {
    color: var(--accent-brass);
  }

  .settlement-name {
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    color: var(--text-primary);
  }

  .tier-pill {
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
    border-radius: 99rem;
    padding: 0 0.5rem;
  }

  .pop-label {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .settlement-polity,
  .form-line {
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .wealth-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .wealth-bar {
    flex: 1;
    height: 0.5rem;
    border-radius: 99rem;
    overflow: hidden;
    display: flex;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
  }

  .ws-elite {
    background: #e5c67b;
  }
  .ws-affluent {
    background: #9fc08e;
  }
  .ws-modest {
    background: #6c93b8;
  }
  .ws-poor {
    background: #8e7968;
  }
  .ws-destitute {
    background: #594b47;
  }

  .prosperity-text {
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .compact-group {
    font-size: 0.75rem;
    color: var(--text-secondary);
    display: grid;
    gap: 0.25rem;
  }

  .group-label {
    font-weight: 400;
    color: var(--text-primary);
  }

  .group-items {
    line-height: 1.3;
  }

  .inst-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .inst-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
  }

  .more-chip {
    color: var(--text-secondary);
  }

  .loading-telemetry {
    height: 5rem;
    padding: 0;
    display: flex;
    align-items: center;
    color: var(--text-secondary);
    font-size: 0.75rem;
  }
</style>
