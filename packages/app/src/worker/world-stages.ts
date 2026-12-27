import {
  computeWorldBounds,
  getDefaultMapWidthKmForTemplate,
  splitEdits,
  type ClimateBandId,
  type WorldEdit,
  type WorldGenerationParams,
  type WorldState,
} from '@fantasy-maps/core';
import {
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
} from '@fantasy-maps/worldgen';
import type { GenerateParams } from './protocol.js';
import { showNames } from './world-names.js';

export type { GenerateParams };

export type StageName = 'base' | 'width' | 'climate';

/** Partial generation params used to build a world along the canonical fixed route. */
export type StageGenerateParams = Partial<WorldGenerationParams>;

/** What each stage of the route does; the worker passes progress-wrapped fns, tests may count calls. */
export interface StageFns {
  /** The base world, born with the recipe's `edits` (so it has its names before anything reads it). */
  generate(seed: number, params: StageGenerateParams, edits?: readonly WorldEdit[]): WorldState;
  generateAsync?(seed: number, params: StageGenerateParams, edits?: readonly WorldEdit[]): Promise<WorldState>;
  rescale(state: WorldState, mapWidthKm: number): void;
  climate(state: WorldState, o: { climateBand: ClimateBandId; temperatureOffsetC: number }): void;
  clone(state: WorldState): WorldState;
  /** Optional zero-copy immutable snapshot/restore (e.g. cached JSB bytes) avoiding 100ms+ `structuredClone`. */
  snapshot?(state: WorldState): Uint8Array | undefined;
  restore?(bytes: Uint8Array): WorldState;
}

const BASE_CLIMATE_BAND: ClimateBandId = 'temperate';
const BASE_TEMPERATURE_OFFSET_C = 0;

/**
 * JSON with object keys sorted recursively, so equal settings produce equal keys
 * regardless of property insertion order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/**
 * The base world's params: `params` at the base Width, Latitude and Regime (seed, template, format,
 * cell, realm and settlement counts, transport, tone and rotation are kept). Bounds, when given, are
 * recomputed for the base as the generate request computes them.
 */
export function baseParamsOf(params: StageGenerateParams): StageGenerateParams {
  const baseWidthKm = getDefaultMapWidthKmForTemplate(params.template);
  const base: StageGenerateParams = {
    ...params,
    mapWidthKm: baseWidthKm,
    climateBand: BASE_CLIMATE_BAND,
    temperatureOffsetC: BASE_TEMPERATURE_OFFSET_C,
  };
  if (params.bounds !== undefined) {
    base.bounds = computeWorldBounds({
      aspect: params.aspectPreset,
      mapWidthKm: baseWidthKm,
      climateBand: BASE_CLIMATE_BAND,
    });
  }
  return base;
}

export interface BuildOptions {
  /**
   * When true and the world is a base world with no post-base stages, defers `keepStage('base')`
   * so the caller can snapshot it after first paint instead of serializing/cloning on the hot path.
   */
  deferKeepLast?: boolean;
}

export interface Built {
  state: WorldState;
  /** The kept stage the build resumed from, or null when it generated the base. */
  resumedFrom: StageName | null;
}

interface Kept {
  key: string;
  state?: WorldState;
  snap?: Uint8Array;
}

/**
 * Builds a world from its settings by one fixed route: the base world, then Width (rescale) when it
 * is not the base width, then Latitude/Regime (climate redone) when they are not the base ones. So
 * identical settings give the identical world, whatever order they were changed in. The latest
 * world of each stage is kept, keyed by the settings it depends on, and a build resumes from the
 * deepest kept stage that still holds.
 *
 * The recipe's hand edits ride along. The ones generation reads (paint) are part of the base's
 * key. Renames are in no key: a kept stage may carry any names, the Width and Climate stages start
 * from the generated names, and the caller brings the world handed out to the recipe's names
 * (`showNames`).
 */
export class WorldStages {
  private readonly kept = new Map<StageName, Kept>();

  constructor(private readonly fns: StageFns) {}

  /** The world for `params`; never returns a kept stage object itself. */
  build(seed: number, params: StageGenerateParams, edits?: readonly WorldEdit[]): Built {
    const { baseParams, baseKey, route } = this.routeOf(seed, params, edits);

    let resumeAt = route.length;
    while (resumeAt > 0 && this.kept.get(route[resumeAt - 1]!.name)?.key !== route[resumeAt - 1]!.key) {
      resumeAt -= 1;
    }

    let state: WorldState;
    let resumedFrom: StageName | null;
    if (resumeAt > 0) {
      resumedFrom = route[resumeAt - 1]!.name;
      state = this.restoreStage(this.kept.get(resumedFrom)!);
    } else if (this.kept.get('base')?.key === baseKey) {
      resumedFrom = 'base';
      state = this.restoreStage(this.kept.get('base')!);
    } else {
      // A new base: the stages kept are of another base, and are dropped before it is made.
      this.kept.clear();
      resumedFrom = null;
      state = this.fns.generate(seed, baseParams, edits);
      this.keepStage('base', baseKey, state);
    }

    for (const stage of route.slice(resumeAt)) {
      stage.run(state);
      this.keepStage(stage.name, stage.key, state);
    }
    return { state, resumedFrom };
  }

  /** Async variant allowing `generateAsync` to overlap Rayon thread-pool boot with single-threaded `mesh`. */
  async buildAsync(
    seed: number,
    params: StageGenerateParams,
    opts: BuildOptions = {},
    edits?: readonly WorldEdit[],
  ): Promise<Built> {
    if (!this.fns.generateAsync) return this.build(seed, params, edits);
    const { baseParams, baseKey, route } = this.routeOf(seed, params, edits);

    let resumeAt = route.length;
    while (resumeAt > 0 && this.kept.get(route[resumeAt - 1]!.name)?.key !== route[resumeAt - 1]!.key) {
      resumeAt -= 1;
    }

    let state: WorldState;
    let resumedFrom: StageName | null;
    if (resumeAt > 0) {
      resumedFrom = route[resumeAt - 1]!.name;
      state = this.restoreStage(this.kept.get(resumedFrom)!);
    } else if (this.kept.get('base')?.key === baseKey) {
      resumedFrom = 'base';
      state = this.restoreStage(this.kept.get('base')!);
    } else {
      this.kept.clear();
      resumedFrom = null;
      state = await this.fns.generateAsync(seed, baseParams, edits);
      if (!(opts.deferKeepLast === true && route.length === 0)) {
        this.keepStage('base', baseKey, state);
      }
    }

    for (const stage of route.slice(resumeAt)) {
      stage.run(state);
      this.keepStage(stage.name, stage.key, state);
    }
    return { state, resumedFrom };
  }

  /**
   * Keeps `state`, the world of `params` (one kept from before, or one whose keeping was deferred),
   * as the last stage of their route, for builds that resume from it.
   */
  keep(seed: number, params: StageGenerateParams, state: WorldState, edits?: readonly WorldEdit[]): void {
    const { baseKey, route } = this.routeOf(seed, params, edits);
    const last = route[route.length - 1];
    this.keepStage(last?.name ?? 'base', last?.key ?? baseKey, state);
  }

  /** Forgets every kept stage. */
  clear(): void {
    this.kept.clear();
  }

  private keepStage(name: StageName, key: string, state: WorldState): void {
    const snap = this.fns.snapshot && this.fns.restore ? this.fns.snapshot(state) : undefined;
    if (snap) {
      this.kept.set(name, { key, snap });
    } else {
      this.kept.set(name, { key, state: this.fns.clone(state) });
    }
  }

  private restoreStage(entry: Kept): WorldState {
    if (entry.snap && this.fns.restore) return this.fns.restore(entry.snap);
    return this.fns.clone(entry.state!);
  }

  /** The base params and key of `params`, and the stages after the base, each keyed by all it depends on. */
  private routeOf(seed: number, params: StageGenerateParams, edits?: readonly WorldEdit[]) {
    const baseWidthKm = getDefaultMapWidthKmForTemplate(params.template);
    const mapWidthKm = params.mapWidthKm ?? baseWidthKm;
    const climateBand = params.climateBand ?? BASE_CLIMATE_BAND;
    const temperatureOffsetC = params.temperatureOffsetC ?? BASE_TEMPERATURE_OFFSET_C;
    const baseParams = baseParamsOf(params);

    // Each stage's key covers everything it depends on, so a key that matches means the stage holds.
    const { generation } = splitEdits(edits ?? []);
    const baseKey = canonicalJson(
      generation.length > 0 ? { seed, params: baseParams, edits: generation } : { seed, params: baseParams },
    );
    const route: { name: StageName; key: string; run: (state: WorldState) => void }[] = [];
    let key = baseKey;
    if (mapWidthKm !== baseWidthKm) {
      key = canonicalJson({ after: key, mapWidthKm });
      route.push({ name: 'width', key, run: (s) => this.fns.rescale(s, mapWidthKm) });
    }
    if (climateBand !== BASE_CLIMATE_BAND || temperatureOffsetC !== BASE_TEMPERATURE_OFFSET_C) {
      key = canonicalJson({ after: key, climateBand, temperatureOffsetC });
      route.push({
        name: 'climate',
        key,
        run: (s) => this.fns.climate(s, { climateBand, temperatureOffsetC }),
      });
    }
    return { baseParams, baseKey, route };
  }
}

/**
 * Canonical settings-to-world entry point shared by the studio worker, tests, and exports:
 * identical settings and edits always produce the identical world via the fixed base → width →
 * climate route, then the recipe's names.
 */
export function buildWorldForSettings(
  seed: number,
  params: StageGenerateParams = {},
  edits?: readonly WorldEdit[],
): WorldState {
  const stages = new WorldStages({
    generate: (s, p, e) => generateWorld({ worldSeed: s, ...p }, { edits: e }),
    rescale: (state, mapWidthKm) => void rescaleWorldState(state, mapWidthKm),
    climate: (state, o) => void recomputeWorldClimate(state, o),
    clone: (state) => structuredClone(state),
  });
  const { state } = stages.build(seed, params, edits);
  showNames(state, edits);
  return state;
}
