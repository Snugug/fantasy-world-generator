import {
  DEFAULT_TARGET_CELL_COUNT,
  MAP_ASPECT_PRESETS,
  type MapFormatId,
  type MapOrientation,
} from '@fantasy-maps/core';
import type { TemplatePreviewSheetSpec } from '../worker/protocol.js';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';
import { rgbaToPngDataUrl } from './template-preview-png.js';

export const PREVIEW_WIDTH = 192;
export const PREVIEW_HEIGHT = 108;
const TARGET_PREVIEW_PIXELS = PREVIEW_WIDTH * PREVIEW_HEIGHT;
const LEGACY_PREVIEW_WIDTH = 96;
const LEGACY_PREVIEW_HEIGHT = 54;
const PREVIEW_SEED = 2026;
const BATCH_CHUNK_SIZE = 4;
const MAX_CACHE_ENTRIES = 84;

export interface PreviewDimensions {
  width: number;
  height: number;
  ratio: number;
}

/**
 * Exact pixel dimensions matching `(formatId, orientation)` at ~20.7k pixels (HiDPI-crisp in
 * the 132px-wide picker card while keeping PNG payloads compact and rasterization fast).
 */
export function previewDimensionsFor(
  formatId: MapFormatId,
  orientation: MapOrientation,
): PreviewDimensions {
  const preset =
    MAP_ASPECT_PRESETS.find((p) => p.format === formatId && p.orientation === orientation) ??
    MAP_ASPECT_PRESETS[0]!;
  const ratio = preset.ratio;
  const even = (v: number) => Math.max(8, Math.round(v / 2) * 2);
  const width = even(Math.sqrt(TARGET_PREVIEW_PIXELS * ratio));
  const height = even(Math.sqrt(TARGET_PREVIEW_PIXELS / ratio));
  return { width, height, ratio };
}

export function previewSpecKey(spec: TemplatePreviewSheetSpec): string {
  return [
    spec.seed >>> 0,
    spec.formatId,
    spec.orientation,
    spec.landmassOrientation,
    spec.rotationQuarterTurns,
    spec.flipHorizontal ? 1 : 0,
    spec.flipVertical ? 1 : 0,
    spec.targetCellCount >>> 0,
  ].join('|');
}

export function previewCacheKey(
  id: CanonicalLandmassTemplate,
  spec: TemplatePreviewSheetSpec,
): string {
  return `${id}|${previewSpecKey(spec)}`;
}

const DEFAULT_LEGACY_SPEC: TemplatePreviewSheetSpec = {
  seed: PREVIEW_SEED,
  formatId: '16:9',
  orientation: 'landscape',
  landmassOrientation: 'landscape',
  rotationQuarterTurns: 0,
  flipHorizontal: false,
  flipVertical: false,
  targetCellCount: DEFAULT_TARGET_CELL_COUNT,
};

/** Bounded LRU cache of PNG data URLs keyed by `(template, full sheet spec)`. */
const cache = new Map<string, string>();

function cacheGet(key: string): string | undefined {
  const val = cache.get(key);
  if (val === undefined) return undefined;
  cache.delete(key);
  cache.set(key, val);
  return val;
}

function cacheSet(key: string, url: string): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, url);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Returns already-cached preview URLs for `ids` under `spec` synchronously (zero flicker). */
export function getCachedTemplatePreviews(
  ids: readonly CanonicalLandmassTemplate[],
  spec: TemplatePreviewSheetSpec,
): Partial<Record<CanonicalLandmassTemplate, string>> {
  const found: Partial<Record<CanonicalLandmassTemplate, string>> = {};
  for (const id of ids) {
    const url = cacheGet(previewCacheKey(id, spec));
    if (url !== undefined) found[id] = url;
  }
  return found;
}

function scheduleIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(task, { timeout: 1000 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(task, 16);
  return () => clearTimeout(handle);
}

/** Yields to the browser input/paint queue using `scheduler.yield()` when available. */
async function yieldToMain(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sched && typeof sched.yield === 'function') {
    await sched.yield();
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export type WorkerBatchRenderer = (
  templates: readonly CanonicalLandmassTemplate[],
  width: number,
  height: number,
  spec: TemplatePreviewSheetSpec,
) => Promise<{ width: number; height: number; rgba: Uint8Array }>;

export interface SpecPreviewLoaderOptions {
  renderBatch: WorkerBatchRenderer;
  priority: 'idle' | 'eager';
  debounceMs?: number;
  scheduleIdle?: (task: () => void) => () => void;
  yieldStep?: () => Promise<void>;
}

export interface PreviewLoadHandle {
  cancel: () => void;
  promoteToEager: () => void;
}

/** Splits `pending` into `[first]` (active template first) followed by Rayon-sized chunks. */
function buildPreviewChunks(
  pending: readonly CanonicalLandmassTemplate[],
): CanonicalLandmassTemplate[][] {
  if (pending.length === 0) return [];
  const chunks: CanonicalLandmassTemplate[][] = [[pending[0]!]];
  for (let i = 1; i < pending.length; i += BATCH_CHUNK_SIZE) {
    chunks.push(pending.slice(i, i + BATCH_CHUNK_SIZE));
  }
  return chunks;
}

class SpecPreviewRunner implements PreviewLoadHandle {
  private readonly dims: PreviewDimensions;
  private readonly chunks: CanonicalLandmassTemplate[][];
  private readonly idleFn: (task: () => void) => () => void;
  private readonly yieldFn: () => Promise<void>;
  private priority: 'idle' | 'eager';
  private stopped = false;
  private warned = false;
  private cancelWait: () => void = () => {};
  private running = false;

  constructor(
    pending: readonly CanonicalLandmassTemplate[],
    private readonly spec: TemplatePreviewSheetSpec,
    private readonly onReady: (id: CanonicalLandmassTemplate, url: string) => void,
    private readonly options: SpecPreviewLoaderOptions,
  ) {
    this.dims = previewDimensionsFor(spec.formatId, spec.orientation);
    this.chunks = buildPreviewChunks(pending);
    this.idleFn = options.scheduleIdle ?? scheduleIdle;
    this.yieldFn = options.yieldStep ?? yieldToMain;
    this.priority = options.priority;
    this.scheduleNext(options.debounceMs ?? 0);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped || this.running || this.chunks.length === 0) return;
    this.cancelWait();
    if (delayMs > 0) {
      const handle = setTimeout(() => {
        this.cancelWait = () => {};
        void this.runNextChunk();
      }, delayMs);
      this.cancelWait = () => clearTimeout(handle);
    } else if (this.priority === 'eager') {
      void this.yieldFn().then(() => {
        if (!this.stopped && !this.running) void this.runNextChunk();
      });
    } else {
      this.cancelWait = this.idleFn(() => {
        this.cancelWait = () => {};
        void this.runNextChunk();
      });
    }
  }

  private async runNextChunk(): Promise<void> {
    if (this.stopped || this.running) return;
    const chunk = this.chunks.shift();
    if (!chunk) return;
    this.running = true;
    try {
      const res = await this.options.renderBatch(chunk, this.dims.width, this.dims.height, this.spec);
      if (this.stopped) return;
      const frameBytes = res.width * res.height * 4;
      for (let i = 0; i < chunk.length; i++) {
        const id = chunk[i]!;
        const slice = res.rgba.subarray(i * frameBytes, (i + 1) * frameBytes);
        const url = rgbaToPngDataUrl(slice, res.width, res.height);
        cacheSet(previewCacheKey(id, this.spec), url);
        this.onReady(id, url);
      }
    } catch (err) {
      if (!this.warned && !this.stopped) {
        console.warn('[template-previews] worker preview batch failed', err);
        this.warned = true;
      }
    } finally {
      this.running = false;
    }
    if (!this.stopped && this.chunks.length > 0) this.scheduleNext(0);
  }

  cancel(): void {
    this.stopped = true;
    this.cancelWait();
  }

  promoteToEager(): void {
    if (this.stopped || this.priority === 'eager') return;
    this.priority = 'eager';
    if (!this.running && this.chunks.length > 0) this.scheduleNext(0);
  }
}

/**
 * Loads full-resolution template previews matching `spec` off the main thread via the world
 * worker. Cached entries are reported synchronously; uncached entries stream in chunks (active
 * template first, then Rayon parallel batches of 4), yielding between batches so UI stays smooth.
 */
export function loadTemplatePreviewsForSpec(
  ids: readonly CanonicalLandmassTemplate[],
  spec: TemplatePreviewSheetSpec,
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  options: SpecPreviewLoaderOptions,
): PreviewLoadHandle {
  const pending: CanonicalLandmassTemplate[] = [];
  for (const id of new Set(ids)) {
    const url = cacheGet(previewCacheKey(id, spec));
    if (url !== undefined) onReady(id, url);
    else pending.push(id);
  }
  if (pending.length === 0) return { cancel: () => {}, promoteToEager: () => {} };
  return new SpecPreviewRunner(pending, spec, onReady, options);
}

export type RenderPreviewUrl = (
  id: CanonicalLandmassTemplate,
  width: number,
  height: number,
  seed: number,
) => string;

export interface PreviewLoaderDeps {
  /** Loads the renderer; by default a dynamic import, so it is not in the main chunk. */
  loadRenderer: () => Promise<RenderPreviewUrl>;
  /** Runs `task` when the main thread is idle; returns a cancel function. */
  scheduleIdle: (task: () => void) => () => void;
}

const defaultDeps: PreviewLoaderDeps = {
  loadRenderer: async () => {
    const [{ initWorldgen }, { renderTemplatePreviewUrl }] = await Promise.all([
      import('@fantasy-maps/worldgen'),
      import('./template-preview-render.js'),
    ]);
    await initWorldgen();
    return renderTemplatePreviewUrl;
  },
  scheduleIdle,
};

/**
 * Legacy single-item idle preview loader (kept for backward-compatible unit tests and direct
 * callers); the Studio UI uses `loadTemplatePreviewsForSpec` over the world worker.
 */
export function loadTemplatePreviews(
  ids: readonly CanonicalLandmassTemplate[],
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  deps: PreviewLoaderDeps = defaultDeps,
): () => void {
  const pending: CanonicalLandmassTemplate[] = [];
  for (const id of new Set(ids)) {
    const url = cacheGet(previewCacheKey(id, DEFAULT_LEGACY_SPEC));
    if (url !== undefined) onReady(id, url);
    else pending.push(id);
  }
  let stopped = false;
  let warned = false;
  let cancelScheduled: () => void = () => {};
  if (pending.length === 0) return () => {};

  const step = (render: RenderPreviewUrl) => {
    if (stopped) return;
    const id = pending.shift();
    if (id === undefined) return;
    const key = previewCacheKey(id, DEFAULT_LEGACY_SPEC);
    let url = cacheGet(key);
    if (url === undefined) {
      try {
        url = render(id, LEGACY_PREVIEW_WIDTH, LEGACY_PREVIEW_HEIGHT, PREVIEW_SEED);
      } catch (err) {
        if (!warned) console.warn(`[template-previews] preview "${id}" failed to render`, err);
        warned = true;
        url = '';
      }
      if (url) cacheSet(key, url);
    }
    if (url) onReady(id, url);
    if (pending.length > 0) cancelScheduled = deps.scheduleIdle(() => step(render));
  };

  cancelScheduled = deps.scheduleIdle(() => {
    deps.loadRenderer().then(
      (render) => step(render),
      (err) => console.warn('[template-previews] preview renderer failed to load', err),
    );
  });

  return () => {
    stopped = true;
    cancelScheduled();
  };
}

/** Test hook: forget rendered previews. */
export function clearTemplatePreviewCache(): void {
  cache.clear();
}
