export type CandidateId = 'baseline' | 'a' | 'b' | 'c';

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
  gpuComputeMs?: number;
  cpuPrepMs?: number;
  uploadMs: number;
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
  worldGenMs: number;
  capital: { lon: number; lat: number };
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
  stepFrame(cam: BakeoffCamera, waitGpuDone?: boolean): Promise<{ cpuMs: number; gpuDoneMs: number }>;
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
  over16msCount: number;
}

export interface TileSetSummary {
  tileCount: number;
  totalP50Ms: number;
  totalP95Ms: number;
  uploadP50Ms: number;
  uploadP95Ms: number;
  gpuComputeP50Ms?: number;
  cpuPrepP50Ms?: number;
}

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
  worldGenMs: number;
  capital: { lon: number; lat: number };
  overviewFirstPaintMs: number;
  overviewFrameCount: number;
  overviewTiles: TileSetSummary;
  citySettleMs: number;
  cityFrameCount: number;
  cityTiles: TileSetSummary;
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
    overviewFirstPaintP50Ms: number;
    overviewFirstPaintP95Ms: number;
    citySettleP50Ms: number;
    citySettleP95Ms: number;
    overviewTileP50Ms: number;
    cityTileP50Ms: number;
    overviewPanCpuP50Ms: number;
    zoomInCpuP50Ms: number;
    cityPanCpuP50Ms: number;
    longTaskCountP50: number;
    longTaskTotalP50Ms: number;
  };
  captures: {
    overview?: ViewpointCapture;
    city?: ViewpointCapture;
  };
}

export interface GpuProbeInfo {
  crossOriginIsolated: boolean;
  hardwareConcurrency: number;
  devicePixelRatio: number;
  webgl2: {
    available: boolean;
    vendor: string | null;
    renderer: string | null;
    maxSamples: number | null;
  };
  webgpu: {
    available: boolean;
    adapterVendor: string | null;
    adapterArchitecture: string | null;
    adapterDevice: string | null;
    adapterDescription: string | null;
    isFallbackAdapter: boolean | null;
    float32Filterable: boolean;
  };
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
}
