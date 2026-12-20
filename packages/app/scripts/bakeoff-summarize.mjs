// Summarizes bakeoff results.json across all 5 candidates (Baseline, A, B, C, D).
import { readFileSync } from 'node:fs';

const CANDIDATE_LABELS = {
  baseline: 'Baseline (TS WebGL2 + Pool)',
  a: 'A: Rust + WebGPU (GPU-First)',
  b: 'B: Rust + WebGPU (WASM Tiles)',
  c: 'C: Rust + WebGL2 (WASM Tiles)',
  d: 'D: Rust + WebGL2 (GPU-First)',
};

const file = process.argv[2] ?? 'reports/bakeoff-55-host/results.json';
const data = JSON.parse(readFileSync(file, 'utf8'));

const med = (arr) => {
  const s = [...arr].filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const fmt = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '—');
const numOrNull = (n, d = 1) => (Number.isFinite(n) ? Number(n.toFixed(d)) : null);
const mb = (b) => (typeof b === 'number' && b > 0 ? (b / (1024 * 1024)).toFixed(1) : '—');
const mbNum = (b) => (typeof b === 'number' && b > 0 ? Number((b / (1024 * 1024)).toFixed(1)) : null);

function extractPhase(runs, phaseKey) {
  const p = (fn) => med(runs.map((r) => fn(r.phases[phaseKey])));
  return {
    cpuP50: p((x) => x.cpuP50Ms),
    cpuP95: p((x) => x.cpuP95Ms),
    cpuP99: p((x) => x.cpuP99Ms),
    gpuP50: p((x) => x.gpuP50Ms),
    gpuP95: p((x) => x.gpuP95Ms),
    gpuTsP50: p((x) => x.gpuTimestampP50Ms),
    gpuTsP95: p((x) => x.gpuTimestampP95Ms),
    wallP50: p((x) => x.wallP50Ms),
    wallP95: p((x) => x.wallP95Ms),
    overC: p((x) => x.over16msCpuCount ?? x.over16msCount),
    overG: p((x) => x.over16msGpuCount),
    overW: p((x) => x.over16msWallCount),
  };
}

function summarizeScenario(sc) {
  const runs = sc.runs;
  const ovPan = extractPhase(runs, 'overviewPan');
  const zoom = extractPhase(runs, 'zoomIn');
  const ctPan = extractPhase(runs, 'cityPan');
  const allCpuP50 = med([ovPan.cpuP50, zoom.cpuP50, ctPan.cpuP50]);
  const allCpuP95 = med([ovPan.cpuP95, zoom.cpuP95, ctPan.cpuP95]);
  const allGpuTsP50 = med([ovPan.gpuTsP50, zoom.gpuTsP50, ctPan.gpuTsP50]);
  const allGpuP50 = med([ovPan.gpuP50, zoom.gpuP50, ctPan.gpuP50]);
  const allWallP50 = med([ovPan.wallP50, zoom.wallP50, ctPan.wallP50]);
  const allWallP95 = med([ovPan.wallP95, zoom.wallP95, ctPan.wallP95]);
  const overC = (ovPan.overC || 0) + (zoom.overC || 0) + (ctPan.overC || 0);
  const overG = (ovPan.overG || 0) + (zoom.overG || 0) + (ctPan.overG || 0);
  const overW = (ovPan.overW || 0) + (zoom.overW || 0) + (ctPan.overW || 0);
  return {
    boot: med(runs.map((r) => r.bootMs ?? 0)),
    wg: med(runs.map((r) => r.worldGenMs)),
    ovFP: med(runs.map((r) => r.overviewFirstPaintMs)),
    ovTile: med(runs.map((r) => r.overviewTiles.totalP50Ms)),
    ovTile95: med(runs.map((r) => r.overviewTiles.totalP95Ms)),
    ovCount: med(runs.map((r) => r.overviewTiles.tileCount)),
    citySetl: med(runs.map((r) => r.citySettleMs)),
    cityTile: med(runs.map((r) => r.cityTiles.totalP50Ms)),
    cityTile95: med(runs.map((r) => r.cityTiles.totalP95Ms)),
    cityCount: med(runs.map((r) => r.cityTiles.tileCount)),
    ovPan, zoom, ctPan,
    allCpuP50, allCpuP95, allGpuTsP50, allGpuP50, allWallP50, allWallP95,
    overC, overG, overW,
    lt: med(runs.map((r) => r.longTasks.count)),
    ltMs: med(runs.map((r) => r.longTasks.totalMs)),
    mem: runs.find((r) => r.memory.jsWasmTotalBytes)?.memory.jsWasmTotalBytes ?? null,
    wasm: med(runs.map((r) => r.memory.wasmMemoryBytes)),
    gpuB: med(runs.map((r) => r.memory.trackedGpuBytes)),
    draws: med(runs.map((r) => r.drawCallsLastFrame)),
    ovGpuC: med(runs.map((r) => r.overviewTiles.gpuComputeP50Ms)),
    ovCpuP: med(runs.map((r) => r.overviewTiles.cpuPrepP50Ms)),
    ctGpuC: med(runs.map((r) => r.cityTiles.gpuComputeP50Ms)),
    ctCpuP: med(runs.map((r) => r.cityTiles.cpuPrepP50Ms)),
  };
}

console.log('=== GPU ===');
console.log(JSON.stringify(data.gpu, null, 2));
if (Array.isArray(data.capitalWarnings) && data.capitalWarnings.length > 0) {
  console.log('\n=== CAPITAL DIVERGENCE WARNINGS ===');
  console.log(JSON.stringify(data.capitalWarnings, null, 2));
}

console.log('\n=== PER-SCENARIO SUMMARY (median across runs) ===');
console.log(
  [
    'cand'.padEnd(9),
    'world'.padEnd(21),
    'theme'.padEnd(18),
    'bootMs'.padStart(7),
    'worldGen'.padStart(9),
    'ovFP'.padStart(8),
    'citySetl'.padStart(9),
    'cpuP50/95'.padStart(12),
    'gpuTsP50'.padStart(9),
    'gpuP50'.padStart(8),
    'wallP50/95'.padStart(12),
    '>16(C/G/W)'.padStart(11),
    'memMB'.padStart(7),
    'wasmMB'.padStart(7),
    'gpuMB'.padStart(7),
    'draws'.padStart(6),
  ].join(' '),
);

const byCand = new Map();
for (const sc of data.scenarios) {
  const row = summarizeScenario(sc);
  console.log(
    [
      sc.candidateId.padEnd(9),
      sc.world.id.padEnd(21),
      sc.styleId.padEnd(18),
      fmt(row.boot).padStart(7),
      fmt(row.wg).padStart(9),
      fmt(row.ovFP).padStart(8),
      fmt(row.citySetl).padStart(9),
      `${fmt(row.allCpuP50, 2)}/${fmt(row.allCpuP95, 2)}`.padStart(12),
      fmt(row.allGpuTsP50, 2).padStart(9),
      fmt(row.allGpuP50, 2).padStart(8),
      `${fmt(row.allWallP50, 2)}/${fmt(row.allWallP95, 2)}`.padStart(12),
      `${fmt(row.overC, 0)}/${fmt(row.overG, 0)}/${fmt(row.overW, 0)}`.padStart(11),
      mb(row.mem).padStart(7),
      mb(row.wasm).padStart(7),
      mb(row.gpuB).padStart(7),
      fmt(row.draws, 0).padStart(6),
    ].join(' '),
  );
  if (!byCand.has(sc.candidateId)) byCand.set(sc.candidateId, []);
  byCand.get(sc.candidateId).push(row);
}

console.log('\n=== AGGREGATE MEDIAN ACROSS WORLD×THEME SCENARIOS ===');
for (const [cand, rows] of byCand) {
  const ovGpuC = med(rows.map((r) => r.ovGpuC));
  const ovCpuP = med(rows.map((r) => r.ovCpuP));
  const ctGpuC = med(rows.map((r) => r.ctGpuC));
  const ctCpuP = med(rows.map((r) => r.ctCpuP));
  console.log(
    JSON.stringify({
      candidate: cand,
      label: CANDIDATE_LABELS[cand] ?? cand,
      bootMs: numOrNull(med(rows.map((r) => r.boot))),
      worldGenMs: numOrNull(med(rows.map((r) => r.wg))),
      overviewFirstPaintMs: numOrNull(med(rows.map((r) => r.ovFP))),
      overviewTileP50Ms: numOrNull(med(rows.map((r) => r.ovTile))),
      overviewTileP95Ms: numOrNull(med(rows.map((r) => r.ovTile95))),
      overviewTileCount: numOrNull(med(rows.map((r) => r.ovCount)), 0),
      citySettleMs: numOrNull(med(rows.map((r) => r.citySetl))),
      cityTileP50Ms: numOrNull(med(rows.map((r) => r.cityTile))),
      cityTileP95Ms: numOrNull(med(rows.map((r) => r.cityTile95))),
      cityTileCount: numOrNull(med(rows.map((r) => r.cityCount)), 0),
      cpuP50Ms: numOrNull(med(rows.map((r) => r.allCpuP50)), 2),
      cpuP95Ms: numOrNull(med(rows.map((r) => r.allCpuP95)), 2),
      gpuTimestampP50Ms: numOrNull(med(rows.map((r) => r.allGpuTsP50)), 2),
      gpuDoneP50Ms: numOrNull(med(rows.map((r) => r.allGpuP50)), 2),
      wallP50Ms: numOrNull(med(rows.map((r) => r.allWallP50)), 2),
      wallP95Ms: numOrNull(med(rows.map((r) => r.allWallP95)), 2),
      ovPanCpuP50: numOrNull(med(rows.map((r) => r.ovPan.cpuP50)), 2),
      ovPanWallP50: numOrNull(med(rows.map((r) => r.ovPan.wallP50)), 2),
      zoomCpuP50: numOrNull(med(rows.map((r) => r.zoom.cpuP50)), 2),
      zoomWallP50: numOrNull(med(rows.map((r) => r.zoom.wallP50)), 2),
      cityPanCpuP50: numOrNull(med(rows.map((r) => r.ctPan.cpuP50)), 2),
      cityPanWallP50: numOrNull(med(rows.map((r) => r.ctPan.wallP50)), 2),
      over16Cpu: numOrNull(med(rows.map((r) => r.overC)), 1),
      over16Gpu: numOrNull(med(rows.map((r) => r.overG)), 1),
      over16Wall: numOrNull(med(rows.map((r) => r.overW)), 1),
      longTaskCount: numOrNull(med(rows.map((r) => r.lt)), 1),
      longTaskTotalMs: numOrNull(med(rows.map((r) => r.ltMs)), 1),
      jsWasmMemMB: mbNum(med(rows.map((r) => r.mem))),
      wasmMemMB: mbNum(med(rows.map((r) => r.wasm))),
      trackedGpuMB: mbNum(med(rows.map((r) => r.gpuB))),
      drawCalls: numOrNull(med(rows.map((r) => r.draws)), 0),
      ...(Number.isFinite(ovGpuC) ? { ovGpuComputeP50Ms: numOrNull(ovGpuC, 2) } : {}),
      ...(Number.isFinite(ovCpuP) ? { ovCpuPrepP50Ms: numOrNull(ovCpuP, 2) } : {}),
      ...(Number.isFinite(ctGpuC) ? { cityGpuComputeP50Ms: numOrNull(ctGpuC, 2) } : {}),
      ...(Number.isFinite(ctCpuP) ? { cityCpuPrepP50Ms: numOrNull(ctCpuP, 2) } : {}),
    }),
  );
}
