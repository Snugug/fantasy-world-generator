import { createBaselineEngine } from './baseline-engine.js';
import { createCandidateAEngine } from './candidate-a/index.js';
import { createCandidateBEngine } from './candidate-b/index.js';
import { createCandidateCEngine } from './candidate-c/index.js';
import { validateBakeoffWgsl } from './wgsl-validate.js';
import { BAKEOFF_THEMES, BAKEOFF_WORLDS } from './camera-script.js';
import { computePixelDiff, rgbaToPngDataUrl } from './pixel-diff.js';
import {
  captureView,
  listRegisteredCandidates,
  probeGpu,
  registerCandidateFactory,
  runScenario,
} from './runner.js';
import type {
  BakeoffReport,
  BakeoffScenarioResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
  CandidateId,
  GpuProbeInfo,
  ViewpointCapture,
  WgslValidationResult,
} from './types.js';

registerCandidateFactory('baseline', createBaselineEngine);
registerCandidateFactory('a', createCandidateAEngine);
registerCandidateFactory('b', createCandidateBEngine);
registerCandidateFactory('c', createCandidateCEngine);

let wgslValidator: (() => Promise<WgslValidationResult>) | null = validateBakeoffWgsl;

export function registerWgslValidator(fn: () => Promise<WgslValidationResult>): void {
  wgslValidator = fn;
}

function resolveWorld(worldId?: string): BakeoffWorldConfig {
  return BAKEOFF_WORLDS.find((w) => w.id === worldId) ?? BAKEOFF_WORLDS[0]!;
}

function getStageContainer(): HTMLElement {
  const el = document.getElementById('bakeoff-stage');
  if (!el) throw new Error('Missing #bakeoff-stage container in bakeoff.html');
  return el;
}

function setStatus(text: string): void {
  const el = document.getElementById('bakeoff-status');
  if (el) el.textContent = text;
}

function setOutput(data: unknown): void {
  const el = document.getElementById('bakeoff-output');
  if (!el) return;
  el.textContent = JSON.stringify(
    data,
    (k, v) => (k === 'rgba' ? `[Uint8Array(${(v as Uint8Array).length})]` : v),
    2,
  );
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
  validateWgsl: () => Promise<WgslValidationResult>;
}

declare global {
  interface Window {
    __bakeoff?: BakeoffWindowApi;
  }
}

async function runScenarioApi(args: AutomationRunScenarioArgs): Promise<BakeoffScenarioResult> {
  const world = resolveWorld(args.worldId);
  const styleId: BakeoffStyleId = args.styleId ?? 'clean-atlas';
  setStatus(`Running ${args.candidateId} / ${world.id} / ${styleId}`);
  const res = await runScenario({
    candidateId: args.candidateId,
    world,
    styleId,
    container: getStageContainer(),
    runs: args.runs ?? 3,
    waitGpuDone: args.waitGpuDone ?? false,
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
  const candidates = args.candidates ?? listRegisteredCandidates();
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
            waitGpuDone: args.waitGpuDone ?? false,
            captureSnapshots: args.captureSnapshots ?? true,
            onStatus: setStatus,
          }),
        );
      }
    }
  }
  const report: BakeoffReport = { generatedAtIso: new Date().toISOString(), gpu, scenarios };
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

async function validateWgslApi(): Promise<WgslValidationResult> {
  if (!wgslValidator) {
    return { supported: false, modules: [], error: 'No WGSL validator registered' };
  }
  return wgslValidator();
}

function buildApi(): BakeoffWindowApi {
  return {
    listCandidates: listRegisteredCandidates,
    probeGpu,
    runScenario: runScenarioApi,
    runAll: runAllApi,
    captureView: captureViewApi,
    compareRgba: compareRgbaApi,
    validateWgsl: validateWgslApi,
  };
}

function populateSelect(
  el: HTMLSelectElement,
  items: ReadonlyArray<{ value: string; label: string }>,
): void {
  el.replaceChildren();
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    el.appendChild(opt);
  }
}

function downloadReportJson(report: BakeoffReport): void {
  const slim = JSON.stringify(
    report,
    (k, v) => (k === 'rgba' ? undefined : k === 'pngDataUrl' ? `[PNG ${String(v).length} chars]` : v),
    2,
  );
  void fetch('/__bakeoff-save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: slim,
  }).catch(() => {});
  const blob = new Blob([slim], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bakeoff-55-host-results.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
}

function wireControls(api: BakeoffWindowApi): void {
  const candSel = document.getElementById('cand-select') as HTMLSelectElement | null;
  const worldSel = document.getElementById('world-select') as HTMLSelectElement | null;
  const themeSel = document.getElementById('theme-select') as HTMLSelectElement | null;
  const runsInput = document.getElementById('runs-input') as HTMLInputElement | null;
  const runBtn = document.getElementById('run-btn') as HTMLButtonElement | null;
  const runAllBtn = document.getElementById('run-all-btn') as HTMLButtonElement | null;
  const capBtn = document.getElementById('capture-btn') as HTMLButtonElement | null;

  if (candSel) {
    populateSelect(candSel, api.listCandidates().map((c) => ({ value: c, label: c })));
  }
  if (worldSel) {
    populateSelect(worldSel, BAKEOFF_WORLDS.map((w) => ({ value: w.id, label: w.id })));
  }
  if (themeSel) {
    populateSelect(themeSel, BAKEOFF_THEMES.map((t) => ({ value: t, label: t })));
  }

  runBtn?.addEventListener('click', () => {
    const candidateId = (candSel?.value as CandidateId) || 'baseline';
    const worldId = worldSel?.value || BAKEOFF_WORLDS[0]!.id;
    const styleId = (themeSel?.value as BakeoffStyleId) || 'clean-atlas';
    const runs = Math.max(1, Number(runsInput?.value) || 1);
    void api.runScenario({ candidateId, worldId, styleId, runs, waitGpuDone: true }).catch((err) => {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  runAllBtn?.addEventListener('click', () => {
    const runs = Math.max(1, Number(runsInput?.value) || 3);
    void api.runAll({ runs, waitGpuDone: true, captureSnapshots: false }).then((report) => {
      downloadReportJson(report);
      setStatus(`Saved (${report.scenarios.length} scenarios)`);
    }).catch((err) => {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  capBtn?.addEventListener('click', () => {
    const candidateId = (candSel?.value as CandidateId) || 'baseline';
    const worldId = worldSel?.value || BAKEOFF_WORLDS[0]!.id;
    const styleId = (themeSel?.value as BakeoffStyleId) || 'clean-atlas';
    void api.captureView({ candidateId, worldId, styleId, view: 'overview' }).then((cap) => {
      setOutput({ ...cap, pngDataUrl: `[PNG ${cap.pngDataUrl.length} chars]` });
    }).catch((err) => {
      setStatus(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
}

async function boot(): Promise<void> {
  const api = buildApi();
  window.__bakeoff = api;
  wireControls(api);

  const probe = await api.probeGpu();
  const gpuBadge = document.getElementById('gpu-badge');
  if (gpuBadge) {
    const gpuName = probe.webgpu.adapterDescription || probe.webgl2.renderer || 'unknown';
    gpuBadge.textContent = `COI:${probe.crossOriginIsolated ? 'on' : 'off'} | GL2:${probe.webgl2.available ? 'ok' : 'no'} | GPU:${probe.webgpu.available ? 'ok' : 'no'} | ${gpuName}`;
  }
  setStatus('Ready');

  if (new URLSearchParams(window.location.search).get('validateWgsl') === '1') {
    setOutput(await api.validateWgsl());
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void boot();
}
