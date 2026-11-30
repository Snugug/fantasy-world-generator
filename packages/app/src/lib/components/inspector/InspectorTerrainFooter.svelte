<script lang="ts">
  import { classifySeismicHazard, type Biome } from '@fantasy-maps/core';
  import { BIOME_SWATCH_HEX } from '../../inspector/inspector-model.js';
  import {
    formatElevation,
    formatPrecipitation,
    formatSlugLabel,
    formatTemperature,
    type DistanceUnit,
    type TemperatureUnit,
  } from '../../studioHelpers.js';

  let {
    biome = null,
    showBiomeRow = false,
    isDepth = false,
    elevationMeters = null,
    minElevM = null,
    maxElevM = null,
    tempMeanC = null,
    minTempC = null,
    maxTempC = null,
    precipMm = 0,
    seismicHazard = 0,
    distanceUnit = 'metric',
    tempUnit = 'celsius',
  }: {
    biome?: Biome | null;
    showBiomeRow?: boolean;
    isDepth?: boolean;
    elevationMeters?: number | null;
    minElevM?: number | null;
    maxElevM?: number | null;
    tempMeanC?: number | null;
    minTempC?: number | null;
    maxTempC?: number | null;
    precipMm?: number;
    seismicHazard?: number;
    distanceUnit?: DistanceUnit;
    tempUnit?: TemperatureUnit;
  } = $props();

  const FEET_PER_METER = 3.28084;

  const elevLabel = $derived.by((): string => {
    if (minElevM !== null && maxElevM !== null) {
      const scale = distanceUnit === 'imperial' ? FEET_PER_METER : 1;
      const unit = distanceUnit === 'imperial' ? 'ft' : 'm';
      const lo = Math.round(minElevM * scale) || 0;
      const hi = Math.round(maxElevM * scale) || 0;
      if (lo === hi) return `${lo.toLocaleString('en-US')} ${unit}`;
      return `${lo.toLocaleString('en-US')}–${hi.toLocaleString('en-US')} ${unit}`;
    }
    const raw = elevationMeters ?? 0;
    return formatElevation(isDepth ? Math.abs(raw) : raw, distanceUnit);
  });

  const tempLabel = $derived.by((): string => {
    if (minTempC !== null && maxTempC !== null) {
      const toDisplay = (c: number) =>
        Math.round(tempUnit === 'fahrenheit' ? (c * 9) / 5 + 32 : c) || 0;
      const unit = tempUnit === 'fahrenheit' ? '°F' : '°C';
      const lo = toDisplay(minTempC);
      const hi = toDisplay(maxTempC);
      if (lo === hi) return `${lo}${unit}`;
      return hi < 0 ? `${lo} to ${hi}${unit}` : `${lo}–${hi}${unit}`;
    }
    return formatTemperature(tempMeanC ?? 0, tempUnit);
  });

  const seismicLabel = $derived(formatSlugLabel(classifySeismicHazard(seismicHazard)));
</script>

<footer class="terrain-foot" data-testid="inspector-terrain-footer">
  {#if showBiomeRow && biome}
    <div class="terrain-biome-row">
      <span
        class="terrain-dot"
        style:background={BIOME_SWATCH_HEX[biome] ?? '#888888'}
        aria-hidden="true"
      ></span>
      <span data-testid="inspector-biome">{formatSlugLabel(biome)}</span>
    </div>
  {/if}
  <div class="metrics-grid tabular">
    <span
      class="metric-item"
      title={isDepth ? 'Water depth' : minElevM !== null ? 'Elevation range' : 'Elevation'}
      data-testid="metric-elevation"
    >
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">
        {isDepth ? 'vertical_align_bottom' : 'elevation'}
      </span>
      <span class="visually-hidden">{isDepth ? 'Depth' : 'Elevation'}: </span>
      <span>{elevLabel}</span>
    </span>
    <span
      class="metric-item"
      title={minTempC !== null ? 'Annual temperature range' : 'Mean annual temperature'}
      data-testid="metric-temperature"
    >
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">device_thermostat</span>
      <span class="visually-hidden">Temperature: </span>
      <span>{tempLabel}</span>
    </span>
    <span
      class="metric-item"
      title={minElevM !== null ? 'Mean annual precipitation' : 'Annual precipitation'}
      data-testid="metric-precipitation"
    >
      <span class="material-symbols-outlined metric-icon" aria-hidden="true">rainy</span>
      <span class="visually-hidden">Precipitation: </span>
      <span>{formatPrecipitation(precipMm, distanceUnit)}</span>
    </span>
    {#if seismicHazard > 0}
      <span
        class="metric-item"
        title={minElevM !== null ? 'Peak seismic hazard' : 'Seismic hazard'}
        data-testid="metric-seismic"
      >
        <span class="material-symbols-outlined metric-icon" aria-hidden="true">earthquake</span>
        <span class="visually-hidden">Seismic hazard: </span>
        <span>{seismicLabel}</span>
      </span>
    {/if}
  </div>
</footer>

<style>
  .terrain-foot {
    display: grid;
    gap: var(--inspector-gap, 0.5rem);
  }

  .terrain-foot:not(:first-child) {
    border-top: 1px solid var(--border-subtle);
    padding-block-start: var(--inspector-pad, 0.75rem);
  }

  .terrain-biome-row {
    display: flex;
    align-items: center;
    gap: var(--inspector-gap, 0.5rem);
    font-size: 0.75rem;
    color: var(--text-primary);
  }

  .terrain-dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
    flex-shrink: 0;
  }

  .metrics-grid {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: var(--inspector-gap, 0.5rem);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-secondary);
  }

  .metric-item {
    display: inline-flex;
    align-items: center;
    gap: var(--inspector-row-gap, 0.25rem);
    min-width: 0;
    white-space: nowrap;
  }

  .metric-icon {
    color: var(--accent-brass);
    flex-shrink: 0;
  }
</style>
