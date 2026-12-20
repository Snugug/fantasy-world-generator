// Drives packages/app/bakeoff.html in Chrome with Vulkan WebGPU enabled.
// Usage:
//   node packages/app/scripts/bakeoff-run.mjs --validate-wgsl [--port 4173]
//   node packages/app/scripts/bakeoff-run.mjs --probe [--headed] [--port 4173]
//   node packages/app/scripts/bakeoff-run.mjs --run-all [--headed] [--port 4173] [--candidates baseline,a,b,c,d] [--runs 3] [--out reports/bakeoff-55]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(resolve(appDir, 'package.json'))('@playwright/test');

const ALL_CANDIDATES = ['baseline', 'a', 'b', 'c', 'd'];

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const has = (k) => argv.includes(`--${k}`);
const splitCsv = (key, fallback) => {
  const raw = arg(key, '');
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts : fallback;
};

const PORT = Number(arg('port', '4173'));
const BASE = `http://127.0.0.1:${PORT}/bakeoff.html`;
const OUT = resolve(appDir, '../..', arg('out', 'reports/bakeoff-55'));

function chromeLaunchOptions() {
  const realChrome = [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/opt/google/chrome/google-chrome',
  ].find((p) => existsSync(p));
  const useSwiftShader = has('swiftshader');
  const args = useSwiftShader
    ? ['--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-webgpu']
    : ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
  return {
    headless: !has('headed'),
    ...(realChrome && !useSwiftShader ? { executablePath: realChrome } : {}),
    args,
  };
}

function saveDataUrlPng(dataUrl, destPath) {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl?.startsWith(prefix)) return;
  writeFileSync(destPath, Buffer.from(dataUrl.slice(prefix.length), 'base64'));
}

async function resolveCandidates(page) {
  const explicit = splitCsv('candidates', null);
  if (explicit) return explicit;
  const registered = await page.evaluate(() => window.__bakeoff.listCandidates());
  const regSet = new Set(registered);
  return ALL_CANDIDATES.filter((c) => regSet.has(c));
}

function checkCapitalWarnings(scenarios, thresholdDeg = 1e-3) {
  const byWorld = new Map();
  for (const sc of scenarios) {
    const cap = sc.runs?.[0]?.capital;
    if (!cap) continue;
    if (!byWorld.has(sc.world.id)) byWorld.set(sc.world.id, new Map());
    const m = byWorld.get(sc.world.id);
    if (!m.has(sc.candidateId)) m.set(sc.candidateId, cap);
  }
  const warnings = [];
  for (const [worldId, m] of byWorld.entries()) {
    const refCand = m.has('baseline') ? 'baseline' : m.keys().next().value;
    if (!refCand) continue;
    const refCap = m.get(refCand);
    for (const [cand, cap] of m.entries()) {
      if (cand === refCand) continue;
      const deltaLonDeg = Math.abs(cap.lon - refCap.lon);
      const deltaLatDeg = Math.abs(cap.lat - refCap.lat);
      const maxDeltaDeg = Math.max(deltaLonDeg, deltaLatDeg);
      if (maxDeltaDeg > thresholdDeg) {
        warnings.push({ worldId, referenceCandidate: refCand, referenceCapital: refCap, candidateId: cand, capital: cap, deltaLonDeg, deltaLatDeg, maxDeltaDeg });
        console.warn(`[warn] Capital divergence on ${worldId}: ${cand} vs ${refCand} maxDelta=${maxDeltaDeg.toFixed(5)} deg`);
      }
    }
  }
  return warnings;
}

async function computePairwiseDiffs(page, captureDataUrls, outDir) {
  const pairs = [
    ['a', 'baseline'],
    ['b', 'baseline'],
    ['c', 'baseline'],
    ['d', 'baseline'],
    ['a', 'b'],
    ['a', 'd'],
    ['b', 'c'],
    ['c', 'd'],
  ];
  const diffs = [];
  for (const [key, map] of Object.entries(captureDataUrls)) {
    for (const [lhs, rhs] of pairs) {
      if (!map[lhs] || !map[rhs]) continue;
      const res = await page.evaluate(
        async ({ urlA, urlB }) => {
          const loadRgba = async (url) => {
            const img = new Image();
            img.src = url;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const id = ctx.getImageData(0, 0, img.width, img.height);
            return { width: img.width, height: img.height, rgba: new Uint8Array(id.data.buffer) };
          };
          const a = await loadRgba(urlA);
          const b = await loadRgba(urlB);
          const d = window.__bakeoff.compareRgba(a.rgba, b.rgba, a.width, a.height);
          return {
            width: a.width, height: a.height, totalPixels: d.totalPixels,
            diffGt0Count: d.diffGt0Count, diffGt2Count: d.diffGt2Count,
            diffGt0Pct: d.diffGt0Pct, diffGt2Pct: d.diffGt2Pct,
            maxChannelDelta: d.maxChannelDelta, meanAbsDelta: d.meanAbsDelta,
            diffPngDataUrl: d.diffPngDataUrl,
          };
        },
        { urlA: map[lhs], urlB: map[rhs] },
      );
      const diffName = `diff-${lhs}-vs-${rhs}-${key}.png`;
      saveDataUrlPng(res.diffPngDataUrl, join(outDir, 'renders', diffName));
      diffs.push({
        viewKey: key, lhs, rhs,
        totalPixels: res.totalPixels, diffGt0Count: res.diffGt0Count, diffGt2Count: res.diffGt2Count,
        diffGt0Pct: res.diffGt0Pct, diffGt2Pct: res.diffGt2Pct,
        maxChannelDelta: res.maxChannelDelta, meanAbsDelta: res.meanAbsDelta,
        diffPng: `renders/${diffName}`,
      });
    }
  }
  return diffs;
}

async function runAllMatrix(page, probe, errors) {
  const candidates = await resolveCandidates(page);
  const worldIds = splitCsv('worlds', ['continents-2026', 'mediterranean-424242']);
  const themes = splitCsv('themes', ['clean-atlas', 'fantasy-parchment']);
  const runs = Number(arg('runs', '3'));
  mkdirSync(join(OUT, 'renders'), { recursive: true });

  const scenarios = [];
  const captureDataUrls = {};
  for (const worldId of worldIds) {
    for (const styleId of themes) {
      for (const candidateId of candidates) {
        const t0 = Date.now();
        const sc = await page.evaluate(
          (opts) => window.__bakeoff.runScenario(opts),
          { candidateId, worldId, styleId, runs, waitGpuDone: true, captureSnapshots: true },
        );
        for (const view of ['overview', 'city']) {
          const cap = sc.captures?.[view];
          if (cap?.pngDataUrl) {
            const viewKey = `${worldId}-${styleId}-${view}`;
            captureDataUrls[viewKey] ??= {};
            captureDataUrls[viewKey][candidateId] = cap.pngDataUrl;
            const name = `${candidateId}-${viewKey}.png`;
            saveDataUrlPng(cap.pngDataUrl, join(OUT, 'renders', name));
            cap.pngDataUrl = `renders/${name}`;
          }
        }
        scenarios.push(sc);
        const s = sc.summary;
        console.log(
          `[done] ${candidateId.padEnd(8)} ${worldId} ${styleId} (${Date.now() - t0}ms): ` +
          `boot=${s.bootP50Ms.toFixed(1)}ms wg=${s.worldGenP50Ms.toFixed(1)}ms ` +
          `ovFP=${s.overviewFirstPaintP50Ms.toFixed(1)}ms citySettle=${s.citySettleP50Ms.toFixed(1)}ms ` +
          `ovPanW=${s.overviewPanWallP50Ms.toFixed(2)}ms zoomW=${s.zoomInWallP50Ms.toFixed(2)}ms cityPanW=${s.cityPanWallP50Ms.toFixed(2)}ms ` +
          `LT=${s.longTaskCountP50} (${s.longTaskTotalP50Ms.toFixed(1)}ms)`,
        );
        writeFileSync(
          join(OUT, 'results.json'),
          JSON.stringify({ generatedAtIso: new Date().toISOString(), gpu: probe, scenarios, pageErrors: errors }, null, 2),
        );
      }
    }
  }
  const capitalWarnings = checkCapitalWarnings(scenarios);
  const pixelDiffs = await computePairwiseDiffs(page, captureDataUrls, OUT);
  const full = {
    generatedAtIso: new Date().toISOString(),
    gpu: probe,
    scenarios,
    ...(capitalWarnings.length > 0 ? { capitalWarnings } : {}),
    pixelDiffs,
    pageErrors: errors,
  };
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(full, null, 2));
  console.log(`Saved full bake-off results to ${join(OUT, 'results.json')} (${scenarios.length} scenarios, ${pixelDiffs.length} diffs, ${capitalWarnings.length} capital warnings, ${errors.length} errors)`);
}

async function runParityOnly(page, probe, errors) {
  const candidates = await resolveCandidates(page);
  const worldIds = splitCsv('worlds', ['continents-2026', 'mediterranean-424242']);
  const themes = splitCsv('themes', ['clean-atlas', 'fantasy-parchment']);
  mkdirSync(join(OUT, 'renders'), { recursive: true });
  const captureDataUrls = {};
  for (const worldId of worldIds) {
    for (const styleId of themes) {
      for (const candidateId of candidates) {
        for (const view of ['overview', 'city']) {
          const t0 = Date.now();
          const cap = await page.evaluate(
            (opts) => window.__bakeoff.captureView(opts),
            { candidateId, worldId, styleId, view, includeRawRgba: false },
          );
          const viewKey = `${worldId}-${styleId}-${view}`;
          captureDataUrls[viewKey] ??= {};
          captureDataUrls[viewKey][candidateId] = cap.pngDataUrl;
          const name = `${candidateId}-${viewKey}.png`;
          saveDataUrlPng(cap.pngDataUrl, join(OUT, 'renders', name));
          console.log(`[cap] ${candidateId.padEnd(8)} ${viewKey} (${Date.now() - t0}ms, ${cap.width}x${cap.height})`);
        }
      }
    }
  }
  const pixelDiffs = await computePairwiseDiffs(page, captureDataUrls, OUT);
  writeFileSync(join(OUT, 'parity.json'), JSON.stringify({ generatedAtIso: new Date().toISOString(), gpu: probe, pixelDiffs, pageErrors: errors }, null, 2));
  console.log(`Saved parity results to ${join(OUT, 'parity.json')} (${pixelDiffs.length} diffs, ${errors.length} errors)`);
}

async function dumpChromeGpu(page) {
  await page.goto('chrome://gpu', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  const txt = await page.evaluate(() => {
    const walk = (root) => {
      let out = '';
      for (const n of root.childNodes) {
        if (n.nodeType === 3) out += n.textContent;
        else if (n.nodeType === 1) {
          if (n.shadowRoot) out += walk(n.shadowRoot);
          out += walk(n);
          if (/^(DIV|LI|TR|H1|H2|H3|P|BR)$/.test(n.tagName)) out += '\n';
        }
      }
      return out;
    };
    return walk(document.body).replace(/\n{2,}/g, '\n');
  });
  const featIdx = txt.indexOf('Graphics Feature Status');
  const verIdx = txt.indexOf('Version Information');
  if (featIdx >= 0 && verIdx > featIdx) console.log(txt.slice(featIdx, verIdx));
  const probIdx = txt.indexOf('Problems Detected');
  const angIdx = txt.indexOf('ANGLE Features');
  if (probIdx >= 0) console.log(txt.slice(probIdx, angIdx > probIdx ? angIdx : probIdx + 2000));
  const dawnIdx = txt.indexOf('Dawn Info');
  const logIdx = txt.indexOf('Log Messages');
  if (dawnIdx >= 0) {
    const dawnTxt = txt.slice(dawnIdx, logIdx > dawnIdx ? logIdx : dawnIdx + 12000);
    console.log('--- DAWN HEADERS ---');
    for (const line of dawnTxt.split('\n')) {
      if (/<.*GPU>|\[WebGPU|Available|Blocklisted|Disabled|SwiftShader|Venus|Intel|Skia|Vulkan/i.test(line)) {
        console.log(line);
      }
    }
  }
  if (logIdx >= 0) console.log('--- LOGS ---\n' + txt.slice(logIdx, logIdx + 2000));
}

async function run() {
  const browser = await chromium.launch(chromeLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(String(e));
    console.error('[pageerror]', String(e));
  });
  page.on('console', (m) => {
    const txt = m.text();
    if (m.type() === 'error') {
      errors.push(txt);
      console.error('[console.error]', txt);
    } else if (has('probe') && m.type() === 'warning') {
      console.log('[console.warn]', txt);
    }
  });
  if (has('chrome-gpu')) {
    await dumpChromeGpu(page);
    await browser.close();
    return;
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__bakeoff), null, { timeout: 30_000 });

  const probe = await page.evaluate(() => window.__bakeoff.probeGpu());
  console.log('GPU_PROBE', JSON.stringify(probe));

  if (has('probe')) {
    const extra = await page.evaluate(async () => {
      const a0 = await navigator.gpu?.requestAdapter();
      const a1 = await navigator.gpu?.requestAdapter({ powerPreference: 'low-power' });
      const a2 = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      const a3 = await navigator.gpu?.requestAdapter({ featureLevel: 'compatibility' });
      const fmt = (a) => (a ? { vendor: a.info?.vendor, arch: a.info?.architecture, desc: a.info?.description, device: a.info?.device, fallback: a.info?.isFallbackAdapter } : null);
      return { default: fmt(a0), lowPower: fmt(a1), highPerf: fmt(a2), compat: fmt(a3) };
    });
    console.log('ADAPTERS', JSON.stringify(extra));
    await browser.close();
    return;
  }
  if (has('validate-wgsl')) {
    const wgsl = await page.evaluate(() => window.__bakeoff.validateWgsl());
    console.log('WGSL_VALIDATION', JSON.stringify(wgsl, null, 2));
    await browser.close();
    if (!wgsl.supported || !wgsl.modules.every((m) => m.ok)) process.exitCode = 1;
    return;
  }
  if (has('parity-only')) await runParityOnly(page, probe, errors);
  if (has('run-all')) await runAllMatrix(page, probe, errors);
  await browser.close();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
