<script lang="ts">
  import type { Institution, Route, Settlement } from '@fantasy-maps/core';
  import {
    formatElevation,
    formatPrecipitation,
    formatSlugLabel,
    formatTemperature,
    isOverlayChecked,
  } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import AirshipIcon from './AirshipIcon.svelte';

  let { store }: { store: WorldStudioStore } = $props();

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

  function formatLandformHint(biome: string, elevationMeters: number): string {
    if (biome === 'lake') return 'Inland Waters';
    if (biome === 'ocean') {
      return elevationMeters > -250 ? 'Continental Shelf' : 'Deep Ocean Basin';
    }
    if (elevationMeters >= 2400) return 'Alpine Highland';
    if (elevationMeters >= 900) return 'Upland Hills';
    if (elevationMeters < 140) return 'Coastal Lowland';
    return 'Interior Plains';
  }
</script>

<aside
  data-testid="feature-inspector"
  aria-label="Hovered Location Telemetry"
  class="studio-panel studio-scroller inspector-card"
>
  {#if store.hoveredHit}
    {@const hit = store.hoveredHit}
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
          <strong class="polity-name">{hit.polity.name}</strong>
        </span>
      {:else if hit.biome === 'ocean' || hit.biome === 'lake'}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Open Waters</span>
      {:else}
        <span class="context-sep" aria-hidden="true">·</span>
        <span class="unclaimed-label">Unclaimed Frontier</span>
      {/if}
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

    {@const showRiver = Boolean(hit.river)}
    {@const showRoute = Boolean(hit.route && isRouteOverlayActive(hit.route))}
    <div class="linear-features-slot" data-testid="inspector-linear-slot">
      {#if showRiver || showRoute}
        {#if showRiver && hit.river}
          <span class="feature-badge" data-testid="inspector-river">
            <span class="material-symbols-outlined" aria-hidden="true">water</span>
            <span class="badge-label">{hit.river.name}</span>
          </span>
        {/if}
        {#if showRoute && hit.route}
          {@const rt = formatRouteSummary(hit.route)}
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
          <span>{formatLandformHint(hit.biome, hit.elevationMeters)}</span>
        </span>
      {/if}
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
            <strong class="settlement-name">{s.name}</strong>
            <span class="tier-pill">{formatSlugLabel(s.administrativeTier)}</span>
          </div>
          <span class="pop-label">{s.population.toLocaleString('en-US')} pop.</span>
        </div>

        {#if settlementPolity && !hit.polity}
          <div class="settlement-polity">
            Realm: <strong>{settlementPolity.name}</strong>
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
    width: 360px;
    max-width: calc(100vw - 24px);
    max-height: 280px;
    overflow-y: auto;
    padding: 11px 13px;
    display: grid;
    gap: 7px;
    font-size: 13.5px;
    line-height: 1.35;
  }

  .context-line {
    height: 20px;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 6px;
    font-size: 13.5px;
    overflow: hidden;
    white-space: nowrap;
  }

  .biome-tag {
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
  }

  .context-sep {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .polity-inline {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    overflow: hidden;
  }

  .polity-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .polity-name {
    color: var(--accent-brass);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .unclaimed-label {
    color: var(--text-secondary);
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .telemetry-row {
    height: 24px;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    overflow: hidden;
    white-space: nowrap;
  }

  abbr.metric-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 13px;
    text-decoration: none;
    border-bottom: 1px dotted rgba(148, 163, 184, 0.45);
    padding-bottom: 1px;
    cursor: help;
    pointer-events: auto;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }

  abbr.metric-chip .material-symbols-outlined {
    color: var(--accent-brass);
    font-size: 20px;
  }

  .linear-features-slot {
    height: 26px;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 6px;
    overflow: hidden;
  }

  .feature-badge {
    height: 26px;
    min-width: 0;
    flex: 0 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    background: var(--panel-inset);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 12.5px;
    color: var(--text-primary);
    overflow: hidden;
    white-space: nowrap;
  }

  .feature-badge .material-symbols-outlined,
  .feature-badge :global(.airship-icon) {
    font-size: 20px;
    color: var(--accent-sage);
    flex-shrink: 0;
  }

  .badge-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .landform-hint {
    height: 26px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    font-size: 12.5px;
    white-space: nowrap;
  }

  .landform-hint .material-symbols-outlined {
    font-size: 20px;
    color: var(--text-muted);
  }

  .settlement-card {
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
    display: grid;
    gap: 6px;
  }

  .settlement-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
  }

  .settlement-title-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .city-icon {
    color: var(--accent-brass);
    font-size: 20px;
  }

  .settlement-name {
    font-family: var(--font-display);
    font-size: 16px;
    color: var(--text-primary);
  }

  .tier-pill {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
    border-radius: 999px;
    padding: 1px 7px;
  }

  .pop-label {
    font-family: var(--font-mono);
    font-size: 12.5px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .settlement-polity,
  .form-line {
    font-size: 12.5px;
    color: var(--text-secondary);
  }

  .wealth-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .wealth-bar {
    flex: 1;
    height: 6px;
    border-radius: 999px;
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
    font-size: 12px;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .compact-group {
    font-size: 12.5px;
    color: var(--text-secondary);
    display: grid;
    gap: 4px;
  }

  .group-label {
    font-weight: 600;
    color: var(--text-primary);
  }

  .group-items {
    line-height: 1.3;
  }

  .inst-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .inst-chip {
    background: var(--panel-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 12px;
  }

  .more-chip {
    color: var(--text-secondary);
  }

  .loading-telemetry {
    min-height: 76px;
    display: flex;
    align-items: center;
    color: var(--text-secondary);
    font-size: 13px;
  }
</style>
