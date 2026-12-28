import {
  DEFAULT_TARGET_CELL_COUNT,
  MAP_ASPECT_PRESETS,
  type MapFormatId,
  type MapOrientation,
} from '@fantasy-maps/core';
import type { TemplatePreviewSheetSpec } from '../worker/protocol.js';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';
import {
  clearTemplatePreviewCache,
  getCachedPreviewUrl,
  getCachedTemplatePreviews,
  previewCacheKey,
  previewSpecKey,
  setCachedPreviewUrl,
  type PersistentPreviewStore,
} from './template-preview-cache.js';
import {
  runLegacyTemplatePreviewLoader,
  scheduleIdleTask,
  type PreviewLoaderDeps,
  type RenderPreviewUrl,
} from './template-preview-legacy.js';
import { rgbaToPngDataUrl } from './template-preview-png.js';

export {
  clearTemplatePreviewCache,
  getCachedTemplatePreviews,
  previewCacheKey,
  previewSpecKey,
  type PersistentPreviewStore,
  type PreviewLoaderDeps,
  type RenderPreviewUrl,
};

export const PREVIEW_WIDTH = 192;
export const PREVIEW_HEIGHT = 108;
/** Fixed canonical seed used for template picker thumbnails so seed rolls never regenerate them. */
export const TEMPLATE_PREVIEW_SEED = 2026;
const TARGET_PREVIEW_PIXELS = PREVIEW_WIDTH * PREVIEW_HEIGHT;
const BATCH_CHUNK_SIZE = 4;

export interface PreviewDimensions {
  width: number;
  height: number;
  ratio: number;
}

/** Sheet framing properties that affect template thumbnail geometry (intentionally excludes `worldSeed`). */
export interface TemplatePreviewSheetFraming {
  formatId: MapFormatId;
  orientation: MapOrientation;
  landmassOrientation: MapOrientation;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  flipHorizontal: boolean;
  flipVertical: boolean;
}

/**
 * Builds the canonical full-resolution (`DEFAULT_TARGET_CELL_COUNT`) template preview spec for a
 * sheet framing. Always stamps `TEMPLATE_PREVIEW_SEED` so rolling or typing a new `worldSeed`
 * triggers zero thumbnail regenerations.
 */
export function templatePreviewSpecFor(
  framing: TemplatePreviewSheetFraming,
): TemplatePreviewSheetSpec {
  return {
    seed: TEMPLATE_PREVIEW_SEED,
    formatId: framing.formatId,
    orientation: framing.orientation,
    landmassOrientation: framing.landmassOrientation,
    rotationQuarterTurns: framing.rotationQuarterTurns,
    flipHorizontal: framing.flipHorizontal,
    flipVertical: framing.flipVertical,
    targetCellCount: DEFAULT_TARGET_CELL_COUNT,
  };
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

const DEFAULT_LEGACY_SPEC: TemplatePreviewSheetSpec = templatePreviewSpecFor({
  formatId: '16:9',
  orientation: 'landscape',
  landmassOrientation: 'landscape',
  rotationQuarterTurns: 0,
  flipHorizontal: false,
  flipVertical: false,
});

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
  priority?: 'idle' | 'eager',
) => Promise<{ width: number; height: number; rgba: Uint8Array }>;

export interface SpecPreviewLoaderOptions {
  renderBatch: WorkerBatchRenderer;
  priority: 'idle' | 'eager';
  debounceMs?: number;
  persistentStore?: PersistentPreviewStore | null;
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
  private chunks: CanonicalLandmassTemplate[][] = [];
  private readonly idleFn: (task: () => void) => () => void;
  private readonly yieldFn: () => Promise<void>;
  private readonly persistentStore: PersistentPreviewStore | null;
  private priority: 'idle' | 'eager';
  private stopped = false;
  private warned = false;
  private hydrating = false;
  private cancelWait: () => void = () => {};
  private running = false;

  constructor(
    pending: readonly CanonicalLandmassTemplate[],
    private readonly spec: TemplatePreviewSheetSpec,
    private readonly onReady: (id: CanonicalLandmassTemplate, url: string) => void,
    private readonly options: SpecPreviewLoaderOptions,
  ) {
    this.dims = previewDimensionsFor(spec.formatId, spec.orientation);
    this.idleFn = options.scheduleIdle ?? scheduleIdleTask;
    this.yieldFn = options.yieldStep ?? yieldToMain;
    this.persistentStore = options.persistentStore ?? null;
    this.priority = options.priority;
    if (this.persistentStore) {
      this.hydrating = true;
      void this.hydrateThenSchedule(pending, options.debounceMs ?? 0);
    } else {
      this.chunks = buildPreviewChunks(pending);
      this.scheduleNext(options.debounceMs ?? 0);
    }
  }

  private async hydrateThenSchedule(
    pending: readonly CanonicalLandmassTemplate[],
    debounceMs: number,
  ): Promise<void> {
    const persisted = await this.persistentStore!.load(pending, this.spec);
    this.hydrating = false;
    if (this.stopped) return;
    const remaining: CanonicalLandmassTemplate[] = [];
    for (const id of pending) {
      const url = persisted[id];
      if (url !== undefined) {
        setCachedPreviewUrl(previewCacheKey(id, this.spec), url);
        this.onReady(id, url);
      } else {
        remaining.push(id);
      }
    }
    if (remaining.length === 0 || this.stopped) return;
    this.chunks = buildPreviewChunks(remaining);
    this.scheduleNext(debounceMs);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped || this.running || this.hydrating || this.chunks.length === 0) return;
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
      const res = await this.options.renderBatch(
        chunk,
        this.dims.width,
        this.dims.height,
        this.spec,
        this.priority,
      );
      if (this.stopped) return;
      const frameBytes = res.width * res.height * 4;
      const persistedBatch: Array<{ id: CanonicalLandmassTemplate; url: string }> = [];
      for (let i = 0; i < chunk.length; i++) {
        const id = chunk[i]!;
        const slice = res.rgba.subarray(i * frameBytes, (i + 1) * frameBytes);
        const url = rgbaToPngDataUrl(slice, res.width, res.height);
        setCachedPreviewUrl(previewCacheKey(id, this.spec), url);
        persistedBatch.push({ id, url });
        this.onReady(id, url);
      }
      if (this.persistentStore && persistedBatch.length > 0) {
        void this.persistentStore.save(persistedBatch, this.spec);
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
    if (!this.running && !this.hydrating && this.chunks.length > 0) this.scheduleNext(0);
  }
}

/**
 * Loads full-resolution template previews matching `spec` off the main thread via the world
 * worker. In-memory cached entries are reported synchronously; persistent-cache hits hydrate
 * without invoking the worker; only uncached entries stream in Rayon parallel chunks.
 */
export function loadTemplatePreviewsForSpec(
  ids: readonly CanonicalLandmassTemplate[],
  spec: TemplatePreviewSheetSpec,
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  options: SpecPreviewLoaderOptions,
): PreviewLoadHandle {
  const pending: CanonicalLandmassTemplate[] = [];
  for (const id of new Set(ids)) {
    const url = getCachedPreviewUrl(previewCacheKey(id, spec));
    if (url !== undefined) onReady(id, url);
    else pending.push(id);
  }
  if (pending.length === 0) return { cancel: () => {}, promoteToEager: () => {} };
  return new SpecPreviewRunner(pending, spec, onReady, options);
}

/**
 * Legacy single-item idle preview loader (kept for backward-compatible unit tests and direct
 * callers); the Studio UI uses `loadTemplatePreviewsForSpec` over the world worker.
 */
export function loadTemplatePreviews(
  ids: readonly CanonicalLandmassTemplate[],
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  deps?: PreviewLoaderDeps,
): () => void {
  return runLegacyTemplatePreviewLoader(ids, DEFAULT_LEGACY_SPEC, TEMPLATE_PREVIEW_SEED, onReady, deps);
}
