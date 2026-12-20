import {
  buildOverviewCameraForWorld,
  buildPanZoomTrajectory,
  CITY_ZOOM,
} from './camera-script.js';
import { percentile, rgbaToPngDataUrl } from './pixel-diff.js';
import {
  measureMemorySnapshot,
  probeGpu,
  startLongTaskMonitor,
  summarizeTiles,
} from './telemetry.js';
import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffRunMetrics,
  BakeoffScenarioResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
  CandidateId,
  PhaseTimingSummary,
  ViewpointCapture,
} from './types.js';

export { probeGpu };

export type EngineFactory = () => BakeoffEngine;

const CANDIDATE_REGISTRY = new Map<CandidateId, EngineFactory>();

/** Registers a candidate engine factory (used by Baseline and Stage 2/3 candidates A, B, C). */
export function registerCandidateFactory(id: CandidateId, factory: EngineFactory): void {
  CANDIDATE_REGISTRY.set(id, factory);
}

/** Looks up a registered candidate engine factory. */
export function getCandidateFactory(id: CandidateId): EngineFactory | undefined {
  return CANDIDATE_REGISTRY.get(id);
}

/** Lists all currently registered candidate IDs in registration order. */
export function listRegisteredCandidates(): CandidateId[] {
  return Array.from(CANDIDATE_REGISTRY.keys());
}

export interface RunScenarioOptions {
  candidateId: CandidateId;
  world: BakeoffWorldConfig;
  styleId: BakeoffStyleId;
  container: HTMLElement;
  runs?: number;
  widthCssPx?: number;
  heightCssPx?: number;
  dpr?: number;
  waitGpuDone?: boolean;
  captureSnapshots?: boolean;
  includeRawRgba?: boolean;
  onStatus?: (message: string) => void;
}

export interface CaptureViewOptions {
  candidateId: CandidateId;
  world: BakeoffWorldConfig;
  styleId: BakeoffStyleId;
  view: 'overview' | 'city';
  container: HTMLElement;
  widthCssPx?: number;
  heightCssPx?: number;
  dpr?: number;
  includeRawRgba?: boolean;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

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

async function runTrajectoryPhase(
  engine: BakeoffEngine,
  frames: ReadonlyArray<BakeoffCamera>,
  waitGpuDone: boolean,
): Promise<PhaseTimingSummary> {
  const cpuMs: number[] = [];
  const gpuMs: number[] = [];
  let over16msCount = 0;
  for (const cam of frames) {
    await nextAnimationFrame();
    const res = await engine.stepFrame(cam, waitGpuDone);
    cpuMs.push(res.cpuMs);
    gpuMs.push(res.gpuDoneMs);
    if (res.cpuMs > 16.67) over16msCount++;
  }
  return {
    frames: frames.length,
    cpuP50Ms: percentile(cpuMs, 50),
    cpuP95Ms: percentile(cpuMs, 95),
    cpuP99Ms: percentile(cpuMs, 99),
    gpuP50Ms: percentile(gpuMs, 50),
    gpuP95Ms: percentile(gpuMs, 95),
    gpuP99Ms: percentile(gpuMs, 99),
    over16msCount,
  };
}

async function captureToViewpoint(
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

type IterationOptions = Required<
  Pick<
    RunScenarioOptions,
    | 'candidateId'
    | 'world'
    | 'styleId'
    | 'container'
    | 'widthCssPx'
    | 'heightCssPx'
    | 'dpr'
    | 'waitGpuDone'
    | 'captureSnapshots'
    | 'includeRawRgba'
  >
> & {
  runIndex: number;
  onStatus?: (message: string) => void;
};

async function runSingleIteration(
  factory: EngineFactory,
  opts: IterationOptions,
): Promise<{ metrics: BakeoffRunMetrics; overviewCap?: ViewpointCapture; cityCap?: ViewpointCapture }> {
  const canvas = createRunCanvas(opts.container, opts.widthCssPx, opts.heightCssPx, opts.dpr);
  const engine = factory();
  try {
    opts.onStatus?.(`${opts.candidateId} run ${opts.runIndex + 1}: init ${opts.world.id} (${opts.styleId})`);
    const { worldGenMs, capital } = await engine.init(
      canvas, opts.widthCssPx, opts.heightCssPx, opts.dpr, opts.world, opts.styleId,
    );
    const overview = buildOverviewCameraForWorld(opts.world);
    const cityView: BakeoffCamera = { centerLon: capital.lon, centerLat: capital.lat, zoom: CITY_ZOOM };

    await engine.setCamera(overview);
    const ovSettle = await engine.waitForSettled();
    const ovStats = await engine.getStats();
    const wantSnap = opts.captureSnapshots && opts.runIndex === 0;
    const overviewCap = wantSnap
      ? await captureToViewpoint(engine, {
          candidateId: opts.candidateId, worldId: opts.world.id, styleId: opts.styleId,
          view: 'overview', camera: overview, includeRawRgba: opts.includeRawRgba,
        })
      : undefined;

    await engine.setCamera(cityView);
    const citySettle = await engine.waitForSettled();
    const cityStats = await engine.getStats();
    const cityCap = wantSnap
      ? await captureToViewpoint(engine, {
          candidateId: opts.candidateId, worldId: opts.world.id, styleId: opts.styleId,
          view: 'city', camera: cityView, includeRawRgba: opts.includeRawRgba,
        })
      : undefined;

    const traj = buildPanZoomTrajectory(overview, capital, opts.widthCssPx);
    const lt = startLongTaskMonitor();
    const overviewPan = await runTrajectoryPhase(engine, traj.overviewPan, opts.waitGpuDone);
    const zoomIn = await runTrajectoryPhase(engine, traj.zoomIn, opts.waitGpuDone);
    const cityPan = await runTrajectoryPhase(engine, traj.cityPan, opts.waitGpuDone);
    const longTasks = lt.stop();

    const finalStats = await engine.getStats();
    const memory = await measureMemorySnapshot(finalStats, opts.runIndex === 0);
    return {
      overviewCap,
      cityCap,
      metrics: {
        runIndex: opts.runIndex,
        worldGenMs,
        capital,
        overviewFirstPaintMs: ovSettle.settleMs,
        overviewFrameCount: ovSettle.frameCount,
        overviewTiles: summarizeTiles(ovStats.tileSamples),
        citySettleMs: citySettle.settleMs,
        cityFrameCount: citySettle.frameCount,
        cityTiles: summarizeTiles(cityStats.tileSamples.slice(ovStats.tileSamples.length)),
        phases: { overviewPan, zoomIn, cityPan },
        longTasks,
        drawCallsLastFrame: finalStats.drawCalls,
        cachedTiles: finalStats.cachedTiles,
        memory,
      },
    };
  } finally {
    await engine.dispose();
  }
}

function summarizeScenarioRuns(runs: ReadonlyArray<BakeoffRunMetrics>): BakeoffScenarioResult['summary'] {
  return {
    overviewFirstPaintP50Ms: percentile(runs.map((r) => r.overviewFirstPaintMs), 50),
    overviewFirstPaintP95Ms: percentile(runs.map((r) => r.overviewFirstPaintMs), 95),
    citySettleP50Ms: percentile(runs.map((r) => r.citySettleMs), 50),
    citySettleP95Ms: percentile(runs.map((r) => r.citySettleMs), 95),
    overviewTileP50Ms: percentile(runs.map((r) => r.overviewTiles.totalP50Ms), 50),
    cityTileP50Ms: percentile(runs.map((r) => r.cityTiles.totalP50Ms), 50),
    overviewPanCpuP50Ms: percentile(runs.map((r) => r.phases.overviewPan.cpuP50Ms), 50),
    zoomInCpuP50Ms: percentile(runs.map((r) => r.phases.zoomIn.cpuP50Ms), 50),
    cityPanCpuP50Ms: percentile(runs.map((r) => r.phases.cityPan.cpuP50Ms), 50),
    longTaskCountP50: percentile(runs.map((r) => r.longTasks.count), 50),
    longTaskTotalP50Ms: percentile(runs.map((r) => r.longTasks.totalMs), 50),
  };
}

/** Runs a full cold-start + city-zoom + 180-frame trajectory scenario across `runs` iterations. */
export async function runScenario(options: RunScenarioOptions): Promise<BakeoffScenarioResult> {
  const factory = getCandidateFactory(options.candidateId);
  if (!factory) {
    throw new Error(`Candidate '${options.candidateId}' is not registered`);
  }
  const runsCount = Math.max(1, options.runs ?? 3);
  const widthCssPx = options.widthCssPx ?? 1280;
  const heightCssPx = options.heightCssPx ?? 720;
  const dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

  const runs: BakeoffRunMetrics[] = [];
  const captures: BakeoffScenarioResult['captures'] = {};
  for (let i = 0; i < runsCount; i++) {
    const res = await runSingleIteration(factory, {
      candidateId: options.candidateId,
      world: options.world,
      styleId: options.styleId,
      container: options.container,
      widthCssPx,
      heightCssPx,
      dpr,
      waitGpuDone: options.waitGpuDone ?? false,
      captureSnapshots: options.captureSnapshots ?? true,
      includeRawRgba: options.includeRawRgba ?? false,
      runIndex: i,
      onStatus: options.onStatus,
    });
    runs.push(res.metrics);
    if (res.overviewCap) captures.overview = res.overviewCap;
    if (res.cityCap) captures.city = res.cityCap;
  }

  return {
    candidateId: options.candidateId,
    world: options.world,
    styleId: options.styleId,
    widthCssPx,
    heightCssPx,
    dpr,
    runs,
    summary: summarizeScenarioRuns(runs),
    captures,
  };
}

/** Captures a single settled static viewpoint (`overview` or `city`) for visual parity diffing. */
export async function captureView(options: CaptureViewOptions): Promise<ViewpointCapture> {
  const factory = getCandidateFactory(options.candidateId);
  if (!factory) throw new Error(`Candidate '${options.candidateId}' is not registered`);
  const widthCssPx = options.widthCssPx ?? 1280;
  const heightCssPx = options.heightCssPx ?? 720;
  const dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const canvas = createRunCanvas(options.container, widthCssPx, heightCssPx, dpr);
  const engine = factory();
  try {
    const { capital } = await engine.init(
      canvas, widthCssPx, heightCssPx, dpr, options.world, options.styleId,
    );
    const camera = options.view === 'city'
      ? { centerLon: capital.lon, centerLat: capital.lat, zoom: CITY_ZOOM }
      : buildOverviewCameraForWorld(options.world);
    await engine.setCamera(camera);
    await engine.waitForSettled();
    return await captureToViewpoint(engine, {
      candidateId: options.candidateId,
      worldId: options.world.id,
      styleId: options.styleId,
      view: options.view,
      camera,
      includeRawRgba: options.includeRawRgba ?? true,
    });
  } finally {
    await engine.dispose();
  }
}
