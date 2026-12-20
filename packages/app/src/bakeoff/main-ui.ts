import { BAKEOFF_THEMES, BAKEOFF_WORLDS } from './camera-script.js';
import { listRegisteredCandidates } from './runner.js';
import {
  ALL_CANDIDATE_IDS,
  CANDIDATE_LABELS,
  type BakeoffReport,
  type BakeoffStyleId,
  type CandidateId,
  type GpuProbeInfo,
} from './types.js';
import type { BakeoffWindowApi } from './main.js';

export function getStageContainer(): HTMLElement {
  const el = document.getElementById('bakeoff-stage');
  if (!el) throw new Error('Missing #bakeoff-stage container in bakeoff.html');
  return el;
}

export function setStatus(text: string): void {
  const el = document.getElementById('bakeoff-status');
  if (el) el.textContent = text;
}

export function setOutput(data: unknown): void {
  const el = document.getElementById('bakeoff-output');
  if (!el) return;
  el.textContent = JSON.stringify(
    data,
    (k, v) => (k === 'rgba' ? `[Uint8Array(${(v as Uint8Array).length})]` : v),
    2,
  );
}

function populateSelect(
  el: HTMLSelectElement,
  items: ReadonlyArray<{ value: string; label: string; disabled?: boolean }>,
): void {
  el.replaceChildren();
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    if (item.disabled) opt.disabled = true;
    el.appendChild(opt);
  }
}

export function refreshCandidateSelect(): void {
  if (typeof document === 'undefined') return;
  const candSel = document.getElementById('cand-select') as HTMLSelectElement | null;
  if (!candSel) return;
  const registered = new Set(listRegisteredCandidates());
  populateSelect(
    candSel,
    ALL_CANDIDATE_IDS.map((c) => ({
      value: c,
      label: registered.has(c) ? CANDIDATE_LABELS[c] : `${CANDIDATE_LABELS[c]} (unregistered)`,
      disabled: !registered.has(c),
    })),
  );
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

export function updateGpuBadge(probe: GpuProbeInfo): void {
  const gpuBadge = document.getElementById('gpu-badge');
  if (!gpuBadge) return;
  const gpuName = probe.webgpu.adapterDescription || probe.webgl2.renderer || 'unknown';
  const ts = `GL2-TQ:${probe.webgl2.disjointTimerQuery ? 'y' : 'n'} GPU-TQ:${probe.webgpu.timestampQuery ? 'y' : 'n'}`;
  gpuBadge.textContent = `COI:${probe.crossOriginIsolated ? 'on' : 'off'} | GL2:${probe.webgl2.available ? 'ok' : 'no'} | GPU:${probe.webgpu.available ? 'ok' : 'no'} | ${ts} | ${gpuName}`;
}

export function wireBakeoffControls(api: BakeoffWindowApi): void {
  const candSel = document.getElementById('cand-select') as HTMLSelectElement | null;
  const worldSel = document.getElementById('world-select') as HTMLSelectElement | null;
  const themeSel = document.getElementById('theme-select') as HTMLSelectElement | null;
  const runsInput = document.getElementById('runs-input') as HTMLInputElement | null;
  const runBtn = document.getElementById('run-btn') as HTMLButtonElement | null;
  const runAllBtn = document.getElementById('run-all-btn') as HTMLButtonElement | null;
  const capBtn = document.getElementById('capture-btn') as HTMLButtonElement | null;

  refreshCandidateSelect();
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
