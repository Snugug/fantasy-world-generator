// Summarizes reports/bakeoff-55-host/results.json (and optional parity diffs) into stdout tables.
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'reports/bakeoff-55-host/results.json';
const data = JSON.parse(readFileSync(file, 'utf8'));

const med = (arr) => {
  const s = [...arr].filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const fmt = (n, d = 1) => (Number.isFinite(n) ? n.toFixed(d) : '—');
const mb = (b) => (typeof b === 'number' && b > 0 ? (b / (1024 * 1024)).toFixed(1) : '—');

console.log('=== GPU ===');
console.log(JSON.stringify(data.gpu, null, 2));
console.log('\n=== PER-SCENARIO SUMMARY (median of 3 runs) ===');
console.log(
  [
    'cand'.padEnd(9),
    'world'.padEnd(21),
    'theme'.padEnd(18),
    'worldGen'.padStart(9),
    'ovFP'.padStart(8),
    'ovTile'.padStart(8),
    'citySetl'.padStart(9),
    'cityTile'.padStart(9),
    'ovPanC/G'.padStart(12),
    'zoomC/G'.padStart(12),
    'ctyPanC/G'.padStart(12),
    'ov>16'.padStart(6),
    'zm>16'.padStart(6),
    'ct>16'.padStart(6),
    'LT'.padStart(5),
    'memMB'.padStart(7),
    'gpuMB'.padStart(7),
    'draws'.padStart(6),
  ].join(' '),
);

const byCand = new Map();
for (const sc of data.scenarios) {
  const runs = sc.runs;
  const wg = med(runs.map((r) => r.worldGenMs));
  const ovFP = med(runs.map((r) => r.overviewFirstPaintMs));
  const ovTile = med(runs.map((r) => r.overviewTiles.totalP50Ms));
  const citySetl = med(runs.map((r) => r.citySettleMs));
  const cityTile = med(runs.map((r) => r.cityTiles.totalP50Ms));
  const ovPanC = med(runs.map((r) => r.phases.overviewPan.cpuP50Ms));
  const ovPanG = med(runs.map((r) => r.phases.overviewPan.gpuP50Ms));
  const zmC = med(runs.map((r) => r.phases.zoomIn.cpuP50Ms));
  const zmG = med(runs.map((r) => r.phases.zoomIn.gpuP50Ms));
  const ctPanC = med(runs.map((r) => r.phases.cityPan.cpuP50Ms));
  const ctPanG = med(runs.map((r) => r.phases.cityPan.gpuP50Ms));
  const ov16 = med(runs.map((r) => r.phases.overviewPan.over16msCount));
  const zm16 = med(runs.map((r) => r.phases.zoomIn.over16msCount));
  const ct16 = med(runs.map((r) => r.phases.cityPan.over16msCount));
  const lt = med(runs.map((r) => r.longTasks.count));
  const mem = runs.find((r) => r.memory.jsWasmTotalBytes)?.memory.jsWasmTotalBytes ?? null;
  const wasm = med(runs.map((r) => r.memory.wasmMemoryBytes));
  const gpuB = med(runs.map((r) => r.memory.trackedGpuBytes));
  const draws = med(runs.map((r) => r.drawCallsLastFrame));
  const ovGpuC = med(runs.map((r) => r.overviewTiles.gpuComputeP50Ms));
  const ovCpuP = med(runs.map((r) => r.overviewTiles.cpuPrepP50Ms));
  const ctGpuC = med(runs.map((r) => r.cityTiles.gpuComputeP50Ms));
  const ctCpuP = med(runs.map((r) => r.cityTiles.cpuPrepP50Ms));

  console.log(
    [
      sc.candidateId.padEnd(9),
      sc.world.id.padEnd(21),
      sc.styleId.padEnd(18),
      fmt(wg).padStart(9),
      fmt(ovFP).padStart(8),
      fmt(ovTile).padStart(8),
      fmt(citySetl).padStart(9),
      fmt(cityTile).padStart(9),
      `${fmt(ovPanC, 2)}/${fmt(ovPanG, 2)}`.padStart(12),
      `${fmt(zmC, 2)}/${fmt(zmG, 2)}`.padStart(12),
      `${fmt(ctPanC, 2)}/${fmt(ctPanG, 2)}`.padStart(12),
      fmt(ov16, 0).padStart(6),
      fmt(zm16, 0).padStart(6),
      fmt(ct16, 0).padStart(6),
      fmt(lt, 0).padStart(5),
      mb(mem).padStart(7),
      mb(gpuB).padStart(7),
      fmt(draws, 0).padStart(6),
    ].join(' '),
  );

  if (!byCand.has(sc.candidateId)) byCand.set(sc.candidateId, []);
  byCand.get(sc.candidateId).push({
    wg, ovFP, ovTile, ovTile95: med(runs.map((r) => r.overviewTiles.totalP95Ms)), ovCount: med(runs.map((r) => r.overviewTiles.tileCount)),
    citySetl, cityTile, cityTile95: med(runs.map((r) => r.cityTiles.totalP95Ms)), cityCount: med(runs.map((r) => r.cityTiles.tileCount)),
    ovPanC, ovPanG, ovPanC95: med(runs.map((r) => r.phases.overviewPan.cpuP95Ms)), ovPanC99: med(runs.map((r) => r.phases.overviewPan.cpuP99Ms)), ovPanG95: med(runs.map((r) => r.phases.overviewPan.gpuP95Ms)),
    zmC, zmG, zmC95: med(runs.map((r) => r.phases.zoomIn.cpuP95Ms)), zmC99: med(runs.map((r) => r.phases.zoomIn.cpuP99Ms)), zmG95: med(runs.map((r) => r.phases.zoomIn.gpuP95Ms)),
    ctPanC, ctPanG, ctPanC95: med(runs.map((r) => r.phases.cityPan.cpuP95Ms)), ctPanC99: med(runs.map((r) => r.phases.cityPan.cpuP99Ms)), ctPanG95: med(runs.map((r) => r.phases.cityPan.gpuP95Ms)),
    ov16, zm16, ct16, lt, ltMs: med(runs.map((r) => r.longTasks.totalMs)),
    mem, wasm, gpuB, draws, ovGpuC, ovCpuP, ctGpuC, ctCpuP,
  });
}

console.log('\n=== AGGREGATE MEDIAN ACROSS ALL 4 WORLD×THEME SCENARIOS ===');
for (const [cand, rows] of byCand) {
  console.log(
    JSON.stringify({
      candidate: cand,
      worldGenMs: Number(fmt(med(rows.map((r) => r.wg)))),
      overviewFirstPaintMs: Number(fmt(med(rows.map((r) => r.ovFP)))),
      overviewTileP50Ms: Number(fmt(med(rows.map((r) => r.ovTile)))),
      overviewTileP95Ms: Number(fmt(med(rows.map((r) => r.ovTile95)))),
      overviewTileCount: Number(fmt(med(rows.map((r) => r.ovCount)), 0)),
      citySettleMs: Number(fmt(med(rows.map((r) => r.citySetl)))),
      cityTileP50Ms: Number(fmt(med(rows.map((r) => r.cityTile)))),
      cityTileP95Ms: Number(fmt(med(rows.map((r) => r.cityTile95)))),
      cityTileCount: Number(fmt(med(rows.map((r) => r.cityCount)), 0)),
      ovPanCpuP50: Number(fmt(med(rows.map((r) => r.ovPanC)), 2)),
      ovPanCpuP95: Number(fmt(med(rows.map((r) => r.ovPanC95)), 2)),
      ovPanCpuP99: Number(fmt(med(rows.map((r) => r.ovPanC99)), 2)),
      ovPanGpuP50: Number(fmt(med(rows.map((r) => r.ovPanG)), 2)),
      ovPanGpuP95: Number(fmt(med(rows.map((r) => r.ovPanG95)), 2)),
      zoomCpuP50: Number(fmt(med(rows.map((r) => r.zmC)), 2)),
      zoomCpuP95: Number(fmt(med(rows.map((r) => r.zmC95)), 2)),
      zoomCpuP99: Number(fmt(med(rows.map((r) => r.zmC99)), 2)),
      zoomGpuP50: Number(fmt(med(rows.map((r) => r.zmG)), 2)),
      zoomGpuP95: Number(fmt(med(rows.map((r) => r.zmG95)), 2)),
      cityPanCpuP50: Number(fmt(med(rows.map((r) => r.ctPanC)), 2)),
      cityPanCpuP95: Number(fmt(med(rows.map((r) => r.ctPanC95)), 2)),
      cityPanCpuP99: Number(fmt(med(rows.map((r) => r.ctPanC99)), 2)),
      cityPanGpuP50: Number(fmt(med(rows.map((r) => r.ctPanG)), 2)),
      cityPanGpuP95: Number(fmt(med(rows.map((r) => r.ctPanG95)), 2)),
      over16Total: Number(fmt(med(rows.map((r) => r.ov16 + r.zm16 + r.ct16)), 1)),
      longTaskCount: Number(fmt(med(rows.map((r) => r.lt)), 1)),
      longTaskTotalMs: Number(fmt(med(rows.map((r) => r.ltMs)), 1)),
      jsWasmMemMB: Number(mb(med(rows.map((r) => r.mem)))),
      wasmMemMB: Number(mb(med(rows.map((r) => r.wasm)))),
      trackedGpuMB: Number(mb(med(rows.map((r) => r.gpuB)))),
      drawCalls: Number(fmt(med(rows.map((r) => r.draws)), 0)),
      ...(cand === 'a'
        ? {
            ovGpuComputeP50Ms: Number(fmt(med(rows.map((r) => r.ovGpuC)), 2)),
            ovCpuPrepP50Ms: Number(fmt(med(rows.map((r) => r.ovCpuP)), 2)),
            cityGpuComputeP50Ms: Number(fmt(med(rows.map((r) => r.ctGpuC)), 2)),
            cityCpuPrepP50Ms: Number(fmt(med(rows.map((r) => r.ctCpuP)), 2)),
          }
        : {}),
    }),
  );
}
