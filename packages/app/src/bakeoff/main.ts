import { createBaselineEngine } from './baseline-engine.js';
import { createCandidateDEngine } from './candidate-d/index.js';
import { BAKEOFF_THEMES, BAKEOFF_WORLDS } from './camera-script.js';
import {
  getStageContainer,
  setOutput,
  setStatus,
  updateGpuBadge,
  wireBakeoffControls,
} from './main-ui.js';
import { computePixelDiff, rgbaToPngDataUrl } from './pixel-diff.js';
import {
  captureView,
  listRegisteredCandidates,
  probeGpu,
  registerCandidateFactory,
  runScenario,
} from './runner.js';
import { checkCapitalDivergence } from './telemetry.js';
import {
  ALL_CANDIDATE_IDS,
  CANDIDATE_LABELS,
  type BakeoffReport,
  type BakeoffScenarioResult,
  type BakeoffStyleId,
  type BakeoffWorldConfig,
  type CandidateId,
  type GpuProbeInfo,
  type ViewpointCapture,
} from './types.js';

registerCandidateFactory('baseline', createBaselineEngine);
registerCandidateFactory('d', createCandidateDEngine);

export { registerCandidateFactory };

function resolveWorld(worldId?: string): BakeoffWorldConfig {
  return BAKEOFF_WORLDS.find((w) => w.id === worldId) ?? BAKEOFF_WORLDS[0]!;
}

interface AutomationRunScenarioArgs {
  candidateId: CandidateId;
  worldId?: string;
  styleId?: BakeoffStyleId;
  runs?: number;
  waitGpuDone?: boolean;
  captureSnapshots?: boolean;
  includeRawRgba?: boolean;
}

interface AutomationCaptureArgs {
  candidateId: CandidateId;
  worldId?: string;
  styleId?: BakeoffStyleId;
  view?: 'overview' | 'city';
  includeRawRgba?: boolean;
}

interface AutomationRunAllArgs {
  candidates?: CandidateId[];
  worldIds?: string[];
  themes?: BakeoffStyleId[];
  runs?: number;
  waitGpuDone?: boolean;
  captureSnapshots?: boolean;
}

export interface BakeoffWindowApi {
  listCandidates: () => CandidateId[];
  probeGpu: () => Promise<GpuProbeInfo>;
  runScenario: (args: AutomationRunScenarioArgs) => Promise<BakeoffScenarioResult>;
  runAll: (args?: AutomationRunAllArgs) => Promise<BakeoffReport>;
  captureView: (args: AutomationCaptureArgs) => Promise<ViewpointCapture>;
  compareRgba: (
    a: Uint8Array,
    b: Uint8Array,
    width: number,
    height: number,
  ) => {
    totalPixels: number;
    diffGt0Count: number;
    diffGt2Count: number;
    diffGt0Pct: number;
    diffGt2Pct: number;
    maxChannelDelta: number;
    meanAbsDelta: number;
    diffPngDataUrl: string;
  };
}

declare global {
  interface Window {
    __bakeoff?: BakeoffWindowApi;
  }
}

async function runScenarioApi(args: AutomationRunScenarioArgs): Promise<BakeoffScenarioResult> {
  const world = resolveWorld(args.worldId);
  const styleId: BakeoffStyleId = args.styleId ?? 'clean-atlas';
  setStatus(`Running ${CANDIDATE_LABELS[args.candidateId]} / ${world.id} / ${styleId}`);
  const res = await runScenario({
    candidateId: args.candidateId,
    world,
    styleId,
    container: getStageContainer(),
    runs: args.runs ?? 3,
    waitGpuDone: args.waitGpuDone ?? true,
    captureSnapshots: args.captureSnapshots ?? true,
    includeRawRgba: args.includeRawRgba ?? false,
    onStatus: setStatus,
  });
  setStatus(`Done ${args.candidateId} / ${world.id} / ${styleId}`);
  setOutput(res);
  return res;
}

async function runAllApi(args: AutomationRunAllArgs = {}): Promise<BakeoffReport> {
  const gpu = await probeGpu();
  const registered = new Set(listRegisteredCandidates());
  const candidates = args.candidates ?? ALL_CANDIDATE_IDS.filter((id) => registered.has(id));
  const worlds = args.worldIds ? args.worldIds.map(resolveWorld) : [...BAKEOFF_WORLDS];
  const themes = args.themes ?? [...BAKEOFF_THEMES];
  const scenarios: BakeoffScenarioResult[] = [];
  for (const candidateId of candidates) {
    for (const world of worlds) {
      for (const styleId of themes) {
        scenarios.push(
          await runScenario({
            candidateId,
            world,
            styleId,
            container: getStageContainer(),
            runs: args.runs ?? 3,
            waitGpuDone: args.waitGpuDone ?? true,
            captureSnapshots: args.captureSnapshots ?? true,
            onStatus: setStatus,
          }),
        );
      }
    }
  }
  const capitalWarnings = checkCapitalDivergence(scenarios);
  const report: BakeoffReport = {
    generatedAtIso: new Date().toISOString(),
    gpu,
    scenarios,
    ...(capitalWarnings.length > 0 ? { capitalWarnings } : {}),
  };
  setStatus(`Complete (${scenarios.length} scenarios)`);
  setOutput(report);
  return report;
}

async function captureViewApi(args: AutomationCaptureArgs): Promise<ViewpointCapture> {
  const world = resolveWorld(args.worldId);
  const styleId: BakeoffStyleId = args.styleId ?? 'clean-atlas';
  const view = args.view ?? 'overview';
  setStatus(`Capturing ${args.candidateId} / ${world.id} / ${styleId} / ${view}`);
  const cap = await captureView({
    candidateId: args.candidateId,
    world,
    styleId,
    view,
    container: getStageContainer(),
    includeRawRgba: args.includeRawRgba ?? true,
  });
  setStatus(`Captured ${args.candidateId} (${cap.width}x${cap.height})`);
  return cap;
}

function compareRgbaApi(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
) {
  const diff = computePixelDiff(a, b, width, height);
  return {
    totalPixels: diff.totalPixels,
    diffGt0Count: diff.diffGt0Count,
    diffGt2Count: diff.diffGt2Count,
    diffGt0Pct: diff.diffGt0Pct,
    diffGt2Pct: diff.diffGt2Pct,
    maxChannelDelta: diff.maxChannelDelta,
    meanAbsDelta: diff.meanAbsDelta,
    diffPngDataUrl: rgbaToPngDataUrl(diff.diffRgba, width, height),
  };
}

function buildApi(): BakeoffWindowApi {
  return {
    listCandidates: listRegisteredCandidates,
    probeGpu,
    runScenario: runScenarioApi,
    runAll: runAllApi,
    captureView: captureViewApi,
    compareRgba: compareRgbaApi,
  };
}

async function boot(): Promise<void> {
  const api = buildApi();
  window.__bakeoff = api;
  wireBakeoffControls(api);

  const probe = await api.probeGpu();
  updateGpuBadge(probe);
  setStatus('Ready');
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void boot();
}
