// Drives packages/app/bakeoff.html in Chrome with Vulkan WebGPU enabled.
// Usage:
//   node packages/app/scripts/bakeoff-run.mjs --validate-wgsl [--port 5173]
//   node packages/app/scripts/bakeoff-run.mjs --probe [--port 5173]
//   node packages/app/scripts/bakeoff-run.mjs --run-all [--candidates baseline,a,b,c] [--runs 3] [--out reports/bakeoff-55]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(resolve(appDir, 'package.json'))('@playwright/test');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const has = (k) => argv.includes(`--${k}`);

const PORT = Number(arg('port', '5173'));
const BASE = `http://127.0.0.1:${PORT}/bakeoff.html`;
const OUT = resolve(appDir, '../..', arg('out', 'reports/bakeoff-55'));

function chromeLaunchOptions() {
  const realChrome = ['/opt/google/chrome/chrome', '/usr/bin/google-chrome'].find((p) => existsSync(p));
  const useSwiftShader = has('swiftshader');
  const args = useSwiftShader
    ? ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader']
    : ['--enable-features=Vulkan', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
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

async function run() {
  const browser = await chromium.launch(chromeLaunchOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__bakeoff), null, { timeout: 30_000 });

  const probe = await page.evaluate(() => window.__bakeoff.probeGpu());
  console.log('GPU_PROBE', JSON.stringify(probe));

  if (has('probe')) {
    await browser.close();
    return;
  }

  if (has('validate-wgsl')) {
    const wgsl = await page.evaluate(() => window.__bakeoff.validateWgsl());
    console.log('WGSL_VALIDATION', JSON.stringify(wgsl, null, 2));
    await browser.close();
    if (!wgsl.supported || !wgsl.modules.every((m) => m.ok)) {
      process.exitCode = 1;
    }
    return;
  }

  if (has('run-all')) {
    const candidates = arg('candidates', '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const runs = Number(arg('runs', '3'));
    const report = await page.evaluate(
      (opts) => window.__bakeoff.runAll(opts),
      {
        ...(candidates.length ? { candidates } : {}),
        runs,
        waitGpuDone: true,
        captureSnapshots: true,
      },
    );
    mkdirSync(join(OUT, 'renders'), { recursive: true });
    for (const sc of report.scenarios) {
      for (const view of ['overview', 'city']) {
        const cap = sc.captures?.[view];
        if (cap?.pngDataUrl) {
          const name = `${sc.candidateId}-${sc.world.id}-${sc.styleId}-${view}.png`;
          saveDataUrlPng(cap.pngDataUrl, join(OUT, 'renders', name));
          cap.pngDataUrl = `renders/${name}`;
        }
      }
    }
    writeFileSync(join(OUT, 'results.json'), JSON.stringify({ ...report, pageErrors: errors }, null, 2));
    console.log(`Saved results to ${join(OUT, 'results.json')} (${report.scenarios.length} scenarios, ${errors.length} errors)`);
  }
  await browser.close();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
