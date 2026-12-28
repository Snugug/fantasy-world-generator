import type { TemplatePreviewSheetSpec } from '../worker/protocol.js';
import type { CanonicalLandmassTemplate } from './studioHelpers.js';
import { getCachedPreviewUrl, previewCacheKey, setCachedPreviewUrl } from './template-preview-cache.js';

const LEGACY_PREVIEW_WIDTH = 96;
const LEGACY_PREVIEW_HEIGHT = 54;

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

export function scheduleIdleTask(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(task, { timeout: 1000 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(task, 16);
  return () => clearTimeout(handle);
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
  scheduleIdle: scheduleIdleTask,
};

/**
 * Legacy single-item idle preview loader (kept for backward-compatible unit tests and direct
 * callers); the Studio UI uses `loadTemplatePreviewsForSpec` over the world worker.
 */
export function runLegacyTemplatePreviewLoader(
  ids: readonly CanonicalLandmassTemplate[],
  legacySpec: TemplatePreviewSheetSpec,
  seed: number,
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  deps: PreviewLoaderDeps = defaultDeps,
): () => void {
  const pending: CanonicalLandmassTemplate[] = [];
  for (const id of new Set(ids)) {
    const url = getCachedPreviewUrl(previewCacheKey(id, legacySpec));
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
    const key = previewCacheKey(id, legacySpec);
    let url = getCachedPreviewUrl(key);
    if (url === undefined) {
      try {
        url = render(id, LEGACY_PREVIEW_WIDTH, LEGACY_PREVIEW_HEIGHT, seed);
      } catch (err) {
        if (!warned) console.warn(`[template-previews] preview "${id}" failed to render`, err);
        warned = true;
        url = '';
      }
      if (url) setCachedPreviewUrl(key, url);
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
