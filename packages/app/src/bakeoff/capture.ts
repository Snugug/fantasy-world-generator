import { buildOverviewCameraForWorld, CITY_ZOOM } from './camera-script.js';
import { rgbaToPngDataUrl } from './pixel-diff.js';
import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffScenarioResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
  CandidateId,
  ViewpointCapture,
} from './types.js';

/** Mounts a brand-new `<canvas>` per run (required because `transferControlToOffscreen` is one-way). */
export function createRunCanvas(
  container: HTMLElement,
  widthCssPx: number,
  heightCssPx: number,
  dpr: number,
): HTMLCanvasElement {
  container.replaceChildren();
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(widthCssPx * dpr));
  canvas.height = Math.max(1, Math.round(heightCssPx * dpr));
  canvas.style.width = `${widthCssPx}px`;
  canvas.style.height = `${heightCssPx}px`;
  canvas.style.display = 'block';
  container.appendChild(canvas);
  return canvas;
}

/** Captures the engine's current settled framebuffer into a `ViewpointCapture` payload. */
export async function captureToViewpoint(
  engine: BakeoffEngine,
  opts: {
    candidateId: CandidateId;
    worldId: string;
    styleId: BakeoffStyleId;
    view: 'overview' | 'city';
    camera: BakeoffCamera;
    includeRawRgba: boolean;
  },
): Promise<ViewpointCapture> {
  const snap = await engine.captureRgba();
  const pngDataUrl = rgbaToPngDataUrl(snap.rgba, snap.width, snap.height);
  return {
    candidateId: opts.candidateId,
    worldId: opts.worldId,
    styleId: opts.styleId,
    view: opts.view,
    camera: opts.camera,
    width: snap.width,
    height: snap.height,
    pngDataUrl,
    ...(opts.includeRawRgba ? { rgba: snap.rgba } : {}),
  };
}

/**
 * Captures settled overview + city snapshots in a dedicated post-timing pass so GPU readbacks
 * never perturb timed iterations (`citySettleMs`, pan/zoom frame times, or Long Tasks).
 */
export async function captureScenarioViewpoints(
  factory: () => BakeoffEngine,
  opts: {
    candidateId: CandidateId;
    world: BakeoffWorldConfig;
    styleId: BakeoffStyleId;
    container: HTMLElement;
    widthCssPx: number;
    heightCssPx: number;
    dpr: number;
    includeRawRgba: boolean;
    onStatus?: (message: string) => void;
  },
): Promise<BakeoffScenarioResult['captures']> {
  opts.onStatus?.(`${opts.candidateId}: capturing overview & city snapshots`);
  const canvas = createRunCanvas(opts.container, opts.widthCssPx, opts.heightCssPx, opts.dpr);
  const engine = factory();
  try {
    const { capital } = await engine.init(
      canvas,
      opts.widthCssPx,
      opts.heightCssPx,
      opts.dpr,
      opts.world,
      opts.styleId,
    );
    const overview = buildOverviewCameraForWorld(opts.world);
    const cityView: BakeoffCamera = { centerLon: capital.lon, centerLat: capital.lat, zoom: CITY_ZOOM };

    await engine.setCamera(overview);
    await engine.waitForSettled();
    const overviewCap = await captureToViewpoint(engine, {
      candidateId: opts.candidateId,
      worldId: opts.world.id,
      styleId: opts.styleId,
      view: 'overview',
      camera: overview,
      includeRawRgba: opts.includeRawRgba,
    });

    await engine.setCamera(cityView);
    await engine.waitForSettled();
    const cityCap = await captureToViewpoint(engine, {
      candidateId: opts.candidateId,
      worldId: opts.world.id,
      styleId: opts.styleId,
      view: 'city',
      camera: cityView,
      includeRawRgba: opts.includeRawRgba,
    });
    return { overview: overviewCap, city: cityCap };
  } finally {
    await engine.dispose();
  }
}
