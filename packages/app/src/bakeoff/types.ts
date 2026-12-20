export type CandidateId = 'baseline' | 'a' | 'b' | 'c' | 'd';

export const ALL_CANDIDATE_IDS: readonly CandidateId[] = ['baseline', 'a', 'b', 'c', 'd'] as const;

export const CANDIDATE_LABELS: Readonly<Record<CandidateId, string>> = {
  baseline: 'Baseline (TS WebGL2 + Pool)',
  a: 'A: Rust + WebGPU (GPU-First)',
  b: 'B: Rust + WebGPU (WASM Tiles)',
  c: 'C: Rust + WebGL2 (WASM Tiles)',
  d: 'D: Rust + WebGL2 (GPU-First)',
};

export type BakeoffStyleId = 'clean-atlas' | 'fantasy-parchment';

export interface BakeoffWorldConfig {
  id: string;
  seed: number;
  templateId: 'continents' | 'mediterranean';
  targetCellCount: number;
}

export interface BakeoffCamera {
  centerLon: number;
  centerLat: number;
  zoom: number;
}

export interface TileTimingSample {
  z: number;
  x: number;
  y: number;
  totalMs: number;
  queueWaitMs?: number;
  compileMs?: number;
  cpuPrepMs?: number;
  gpuComputeMs?: number;
  uploadMs?: number;
}

export interface BakeoffFrameStats {
  pendingTiles: number;
  cachedTiles: number;
  drawCalls: number;
  wasmMemoryBytes: number;
  trackedGpuBytes: number;
  tileSamples: TileTimingSample[];
}

export interface BakeoffInitResult {
  /** Engine/WASM/device/atlas bootstrap time prior to world generation (defaults to 0). */
  bootMs?: number;
  worldGenMs: number;
  capital: { lon: number; lat: number };
}

export interface BakeoffStepResult {
  cpuMs: number;
  gpuDoneMs: number;
  /** True hardware GPU execution time via WebGPU `timestamp-query` or WebGL2 disjoint timer query. */
  gpuTimestampMs?: number | null;
}

export interface BakeoffEngine {
  readonly id: CandidateId;
  init(
    canvas: HTMLCanvasElement,
    widthCssPx: number,
    heightCssPx: number,
    dpr: number,
    world: BakeoffWorldConfig,
    styleId: BakeoffStyleId,
  ): Promise<BakeoffInitResult>;
  setStyle(styleId: BakeoffStyleId): Promise<void>;
  setCamera(cam: BakeoffCamera): Promise<void>;
  /** Waits until all tiles for the current camera are compiled, uploaded, and drawn. */
  waitForSettled(): Promise<{ settleMs: number; frameCount: number }>;
  /** Renders one frame at the given camera; resolves when submitted (and optionally GPU-finished). */
  stepFrame(cam: BakeoffCamera, waitGpuDone?: boolean): Promise<BakeoffStepResult>;
  /** Captures RGBA8 top-down pixels at current framebuffer resolution for parity diffing. */
  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }>;
  getStats(): Promise<BakeoffFrameStats>;
  dispose(): Promise<void>;
}

/** Exact representative-slice layer IDs from Spec §5.1 (23 layers including `terrain`). */
export const SLICE_LAYER_IDS = [
  'map-ocean',
  'landmass',
  'terrain',
  'polities',
  'city-ground',
  'city-rail-ground',
  'lakes',
  'rivers',
  'river-water',
  'river-bars',
  'city-water',
  'borders',
  'city-streets',
  'routes',
  'city-rail-tracks',
  'rails',
  'coastlines',
  'map-frame',
  'city-walls',
  'city-buildings',
  'country-labels',
  'city-labels',
  'city-micro-labels',
] as const;

export type SliceLayerId = (typeof SLICE_LAYER_IDS)[number];

export interface BakeoffTrajectory {
  overviewPan: BakeoffCamera[];
  zoomIn: BakeoffCamera[];
  cityPan: BakeoffCamera[];
}

export interface PixelDiffResult {
  totalPixels: number;
  diffGt0Count: number;
  diffGt2Count: number;
  diffGt0Pct: number;
  diffGt2Pct: number;
  maxChannelDelta: number;
  meanAbsDelta: number;
  diffRgba: Uint8Array;
}

export interface PhaseTimingSummary {
  frames: number;
  cpuP50Ms: number;
  cpuP95Ms: number;
  cpuP99Ms: number;
  gpuP50Ms: number;
  gpuP95Ms: number;
  gpuP99Ms: number;
  gpuTimestampP50Ms: number | null;
  gpuTimestampP95Ms: number | null;
  wallP50Ms: number;
  wallP95Ms: number;
  wallP99Ms: number;
  /** Kept for compatibility; equals `over16msCpuCount`. */
  over16msCount: number;
  over16msCpuCount: number;
  over16msGpuCount: number;
  over16msWallCount: number;
}

export interface TileTimingSummary {
  tileCount: number;
  totalP50Ms: number;
  totalP95Ms: number;
  queueWaitP50Ms?: number;
  queueWaitP95Ms?: number;
  compileP50Ms?: number;
  compileP95Ms?: number;
  cpuPrepP50Ms?: number;
  cpuPrepP95Ms?: number;
  gpuComputeP50Ms?: number;
  gpuComputeP95Ms?: number;
  uploadP50Ms: number;
  uploadP95Ms: number;
}

/** Backward-compatible alias for `TileTimingSummary`. */
export type TileSetSummary = TileTimingSummary;

export interface LongTaskSummary {
  supported: boolean;
  count: number;
  totalMs: number;
  blockingTimeMs: number;
  maxMs: number;
}

export interface MemorySnapshot {
  jsWasmTotalBytes: number | null;
  wasmMemoryBytes: number;
  trackedGpuBytes: number;
}

export interface BakeoffRunMetrics {
  runIndex: number;
  bootMs: number;
  worldGenMs: number;
  capital: { lon: number; lat: number };
  overviewFirstPaintMs: number;
  overviewFrameCount: number;
  overviewTiles: TileTimingSummary;
  citySettleMs: number;
  cityFrameCount: number;
  cityTiles: TileTimingSummary;
  phases: {
    overviewPan: PhaseTimingSummary;
    zoomIn: PhaseTimingSummary;
    cityPan: PhaseTimingSummary;
  };
  longTasks: LongTaskSummary;
  drawCallsLastFrame: number;
  cachedTiles: number;
  memory: MemorySnapshot;
}

export interface ViewpointCapture {
  candidateId: CandidateId;
  worldId: string;
  styleId: BakeoffStyleId;
  view: 'overview' | 'city';
  camera: BakeoffCamera;
  width: number;
  height: number;
  pngDataUrl: string;
  rgba?: Uint8Array;
}

export interface BakeoffScenarioResult {
  candidateId: CandidateId;
  world: BakeoffWorldConfig;
  styleId: BakeoffStyleId;
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
  runs: BakeoffRunMetrics[];
  summary: {
    bootP50Ms: number;
    worldGenP50Ms: number;
    overviewFirstPaintP50Ms: number;
    overviewFirstPaintP95Ms: number;
    citySettleP50Ms: number;
    citySettleP95Ms: number;
    overviewTileP50Ms: number;
    cityTileP50Ms: number;
    overviewPanCpuP50Ms: number;
    zoomInCpuP50Ms: number;
    cityPanCpuP50Ms: number;
    overviewPanWallP50Ms: number;
    zoomInWallP50Ms: number;
    cityPanWallP50Ms: number;
    longTaskCountP50: number;
    longTaskTotalP50Ms: number;
  };
  captures: {
    overview?: ViewpointCapture;
    city?: ViewpointCapture;
  };
}

export interface ThreadBudgetInfo {
  bakeoffRayonThreads: number;
  baselineWorldThreads: number;
  baselineTileWorkers: number;
  baselineTileThreadsEach: number;
  baselineEffectiveTileWorkers: number;
  baselinePeakConcurrentThreads: number;
  baselineTotalPoolThreads: number;
}

export interface GpuProbeInfo {
  crossOriginIsolated: boolean;
  hardwareConcurrency: number;
  devicePixelRatio: number;
  threadBudget: ThreadBudgetInfo;
  webgl2: {
    available: boolean;
    vendor: string | null;
    renderer: string | null;
    maxSamples: number | null;
    disjointTimerQuery: boolean;
  };
  webgpu: {
    available: boolean;
    adapterVendor: string | null;
    adapterArchitecture: string | null;
    adapterDevice: string | null;
    adapterDescription: string | null;
    isFallbackAdapter: boolean | null;
    float32Filterable: boolean;
    timestampQuery: boolean;
  };
}

export interface CapitalDivergenceWarning {
  worldId: string;
  referenceCandidate: CandidateId;
  referenceCapital: { lon: number; lat: number };
  candidateId: CandidateId;
  capital: { lon: number; lat: number };
  deltaLonDeg: number;
  deltaLatDeg: number;
  maxDeltaDeg: number;
}

export interface WgslModuleValidation {
  name: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface WgslValidationResult {
  supported: boolean;
  modules: WgslModuleValidation[];
  error?: string;
}

export interface BakeoffReport {
  generatedAtIso: string;
  gpu: GpuProbeInfo;
  scenarios: BakeoffScenarioResult[];
  capitalWarnings?: CapitalDivergenceWarning[];
}
