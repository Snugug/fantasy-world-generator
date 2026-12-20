import {
  buildOverviewCameraForWorld,
  buildPanZoomTrajectory,
  CITY_ZOOM,
} from './camera-script.js';
import {
  captureScenarioViewpoints,
  captureToViewpoint,
  createRunCanvas,
} from './capture.js';
import {
  measureMemorySnapshot,
  probeGpu,
  startLongTaskMonitor,
  summarizePhaseSamples,
  summarizeScenarioRuns,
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

export { createRunCanvas, probeGpu };

export type EngineFactory = () => BakeoffEngine;

const CANDIDATE_REGISTRY = new Map<CandidateId, EngineFactory>();

/** Registers a candidate engine factory (used by Baseline and Candidates A, B, C, D). */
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

async function runTrajectoryPhase(
  engine: BakeoffEngine,
  frames: ReadonlyArray<BakeoffCamera>,
  waitGpuDone: boolean,
): Promise<PhaseTimingSummary> {
  const cpuMs: number[] = [];
  const gpuDoneMs: number[] = [];
  const gpuTimestampMs: number[] = [];
  const wallMs: number[] = [];
  for (const cam of frames) {
    await nextAnimationFrame();
    const tWall0 = performance.now();
    const res = await engine.stepFrame(cam, waitGpuDone);
    wallMs.push(performance.now() - tWall0);
    cpuMs.push(res.cpuMs);
    gpuDoneMs.push(res.gpuDoneMs);
    if (typeof res.gpuTimestampMs === 'number' && Number.isFinite(res.gpuTimestampMs)) {
      gpuTimestampMs.push(res.gpuTimestampMs);
    }
  }
  return summarizePhaseSamples(cpuMs, gpuDoneMs, gpuTimestampMs, wallMs);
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
  >
> & {
  runIndex: number;
  onStatus?: (message: string) => void;
};

/** Executes one clean timed iteration with ZERO mid-run `captureRgba()` readbacks. */
async function runSingleIteration(
  factory: EngineFactory,
  opts: IterationOptions,
): Promise<BakeoffRunMetrics> {
  const canvas = createRunCanvas(opts.container, opts.widthCssPx, opts.heightCssPx, opts.dpr);
  const engine = factory();
  try {
    opts.onStatus?.(`${opts.candidateId} run ${opts.runIndex + 1}: init ${opts.world.id} (${opts.styleId})`);
    const initRes = await engine.init(
      canvas, opts.widthCssPx, opts.heightCssPx, opts.dpr, opts.world, opts.styleId,
    );
    const bootMs = initRes.bootMs ?? 0;
    const { worldGenMs, capital } = initRes;
    const overview = buildOverviewCameraForWorld(opts.world);
    const cityView: BakeoffCamera = { centerLon: capital.lon, centerLat: capital.lat, zoom: CITY_ZOOM };

    await engine.setCamera(overview);
    const tOv0 = performance.now();
    const ovSettle = await engine.waitForSettled();
    const overviewFirstPaintMs = performance.now() - tOv0;
    const ovStats = await engine.getStats();

    await engine.setCamera(cityView);
    const tCity0 = performance.now();
    const citySettle = await engine.waitForSettled();
    const citySettleMs = performance.now() - tCity0;
    const cityStats = await engine.getStats();

    const traj = buildPanZoomTrajectory(overview, capital, opts.widthCssPx);
    const lt = startLongTaskMonitor();
    const overviewPan = await runTrajectoryPhase(engine, traj.overviewPan, opts.waitGpuDone);
    const zoomIn = await runTrajectoryPhase(engine, traj.zoomIn, opts.waitGpuDone);
    const cityPan = await runTrajectoryPhase(engine, traj.cityPan, opts.waitGpuDone);
    const longTasks = lt.stop();

    const finalStats = await engine.getStats();
    const memory = await measureMemorySnapshot(finalStats, opts.runIndex === 0);
    return {
      runIndex: opts.runIndex,
      bootMs,
      worldGenMs,
      capital,
      overviewFirstPaintMs,
      overviewFrameCount: ovSettle.frameCount,
      overviewTiles: summarizeTiles(ovStats.tileSamples),
      citySettleMs,
      cityFrameCount: citySettle.frameCount,
      cityTiles: summarizeTiles(cityStats.tileSamples.slice(ovStats.tileSamples.length)),
      phases: { overviewPan, zoomIn, cityPan },
      longTasks,
      drawCallsLastFrame: finalStats.drawCalls,
      cachedTiles: finalStats.cachedTiles,
      memory,
    };
  } finally {
    await engine.dispose();
  }
}

/** Runs a full cold-start + city-zoom + 180-frame trajectory scenario across `runs` timed iterations. */
export async function runScenario(options: RunScenarioOptions): Promise<BakeoffScenarioResult> {
  const factory = getCandidateFactory(options.candidateId);
  if (!factory) {
    throw new Error(`Candidate '${options.candidateId}' is not registered`);
  }
  const runsCount = Math.max(1, options.runs ?? 3);
  const widthCssPx = options.widthCssPx ?? 1280;
  const heightCssPx = options.heightCssPx ?? 720;
  const dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const waitGpuDone = options.waitGpuDone ?? true;

  const runs: BakeoffRunMetrics[] = [];
  for (let i = 0; i < runsCount; i++) {
    runs.push(
      await runSingleIteration(factory, {
        candidateId: options.candidateId,
        world: options.world,
        styleId: options.styleId,
        container: options.container,
        widthCssPx,
        heightCssPx,
        dpr,
        waitGpuDone,
        runIndex: i,
        onStatus: options.onStatus,
      }),
    );
  }

  const captures =
    options.captureSnapshots ?? true
      ? await captureScenarioViewpoints(factory, {
          candidateId: options.candidateId,
          world: options.world,
          styleId: options.styleId,
          container: options.container,
          widthCssPx,
          heightCssPx,
          dpr,
          includeRawRgba: options.includeRawRgba ?? false,
          onStatus: options.onStatus,
        })
      : {};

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
