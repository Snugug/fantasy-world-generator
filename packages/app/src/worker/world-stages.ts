import {
  computeWorldBounds,
  DEFAULT_MAP_WIDTH_KM,
  type ClimateBandId,
  type WorldState,
} from '@fantasy-maps/core';
import type { WorkerRequest } from './protocol.js';

/** The `params` of a generate request. */
export type GenerateParams = Extract<WorkerRequest, { type: 'generate' }>['params'];

export type StageName = 'base' | 'width' | 'climate';

/** What each stage of the route does; the worker passes the generator's, tests may count calls. */
export interface StageFns {
  generate(seed: number, params: GenerateParams): WorldState;
  rescale(state: WorldState, mapWidthKm: number): void;
  climate(state: WorldState, o: { climateBand: ClimateBandId; temperatureOffsetC: number }): void;
  clone(state: WorldState): WorldState;
}

const BASE_CLIMATE_BAND: ClimateBandId = 'temperate';
const BASE_TEMPERATURE_OFFSET_C = 0;

/**
 * The base world's params: `params` at the base Width, Latitude and Regime (seed, template, format,
 * cell, realm and settlement counts, transport and rotation are kept). Bounds, when given, are
 * recomputed for the base as the generate request computes them.
 */
export function baseParamsOf(params: GenerateParams): GenerateParams {
  const base: GenerateParams = {
    ...params,
    mapWidthKm: DEFAULT_MAP_WIDTH_KM,
    climateBand: BASE_CLIMATE_BAND,
    temperatureOffsetC: BASE_TEMPERATURE_OFFSET_C,
  };
  if (params.bounds !== undefined) {
    base.bounds = computeWorldBounds({
      aspect: params.aspectPreset,
      mapWidthKm: DEFAULT_MAP_WIDTH_KM,
      climateBand: BASE_CLIMATE_BAND,
    });
  }
  return base;
}

/** JSON with object keys sorted, so equal settings give equal keys whatever order they were set in. */
function keyOf(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

interface Kept {
  key: string;
  state: WorldState;
}

/**
 * Builds a world from its settings by one fixed route: the base world, then Width (rescale) when it
 * is not the base width, then Latitude/Regime (climate redone) when they are not the base ones. So
 * identical settings give the identical world, whatever order they were changed in. The latest
 * world of each stage is kept, keyed by the settings it depends on, and a build resumes from the
 * deepest kept stage that still holds.
 */
export class WorldStages {
  private readonly kept = new Map<StageName, Kept>();

  constructor(private readonly fns: StageFns) {}

  /** The world for `params`; never returns a kept stage object itself. */
  build(seed: number, params: GenerateParams): { state: WorldState; resumedFrom: StageName | null } {
    const mapWidthKm = params.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
    const climateBand = params.climateBand ?? BASE_CLIMATE_BAND;
    const temperatureOffsetC = params.temperatureOffsetC ?? BASE_TEMPERATURE_OFFSET_C;
    const baseParams = baseParamsOf(params);

    // Each stage's key covers everything it depends on, so a key that matches means the stage holds.
    const baseKey = keyOf({ seed, params: baseParams });
    const route: { name: StageName; key: string; run: (state: WorldState) => void }[] = [];
    let key = baseKey;
    if (mapWidthKm !== DEFAULT_MAP_WIDTH_KM) {
      key = keyOf({ after: key, mapWidthKm });
      route.push({ name: 'width', key, run: (s) => this.fns.rescale(s, mapWidthKm) });
    }
    if (climateBand !== BASE_CLIMATE_BAND || temperatureOffsetC !== BASE_TEMPERATURE_OFFSET_C) {
      key = keyOf({ after: key, climateBand, temperatureOffsetC });
      route.push({
        name: 'climate',
        key,
        run: (s) => this.fns.climate(s, { climateBand, temperatureOffsetC }),
      });
    }

    let resumeAt = route.length;
    while (resumeAt > 0 && this.kept.get(route[resumeAt - 1]!.name)?.key !== route[resumeAt - 1]!.key) {
      resumeAt -= 1;
    }

    let state: WorldState;
    let resumedFrom: StageName | null;
    if (resumeAt > 0) {
      resumedFrom = route[resumeAt - 1]!.name;
      state = this.fns.clone(this.kept.get(resumedFrom)!.state);
    } else if (this.kept.get('base')?.key === baseKey) {
      resumedFrom = 'base';
      state = this.fns.clone(this.kept.get('base')!.state);
    } else {
      resumedFrom = null;
      state = this.fns.generate(seed, baseParams);
      this.keep('base', baseKey, state);
    }

    for (const stage of route.slice(resumeAt)) {
      stage.run(state);
      this.keep(stage.name, stage.key, state);
    }
    return { state, resumedFrom };
  }

  /** Forgets every kept stage. */
  clear(): void {
    this.kept.clear();
  }

  private keep(name: StageName, key: string, state: WorldState): void {
    this.kept.set(name, { key, state: this.fns.clone(state) });
  }
}
