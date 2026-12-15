import type { CanonicalLandmassTemplate } from './studioHelpers.js';

export const PREVIEW_WIDTH = 96;
export const PREVIEW_HEIGHT = 54;
const PREVIEW_SEED = 2026;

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

function scheduleIdle(task: () => void): () => void {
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
  scheduleIdle,
};

/** Rendered previews, kept for the page's lifetime (they never change). */
const cache = new Map<CanonicalLandmassTemplate, string>();

/**
 * Renders the previews for `ids` off the load path: cached ones are reported at
 * once; the rest are rendered in order, one per idle callback, so no single long
 * task blocks the main thread. Returns a function that stops further rendering.
 */
export function loadTemplatePreviews(
  ids: readonly CanonicalLandmassTemplate[],
  onReady: (id: CanonicalLandmassTemplate, url: string) => void,
  deps: PreviewLoaderDeps = defaultDeps,
): () => void {
  const pending: CanonicalLandmassTemplate[] = [];
  for (const id of new Set(ids)) {
    const url = cache.get(id);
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
    let url = cache.get(id);
    if (url === undefined) {
      // A failed preview leaves its thumbnail empty; it must not stop the others.
      try {
        url = render(id, PREVIEW_WIDTH, PREVIEW_HEIGHT, PREVIEW_SEED);
      } catch (err) {
        if (!warned) console.warn(`[template-previews] preview "${id}" failed to render`, err);
        warned = true;
        url = '';
      }
      if (url) cache.set(id, url);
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
