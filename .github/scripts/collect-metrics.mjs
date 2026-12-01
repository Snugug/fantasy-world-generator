import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const mode = process.argv[2];
const outPath = process.argv[3];

if (!mode || !outPath) {
  console.error('Usage: node collect-metrics.mjs <unit|coverage|e2e> <output-path>');
  process.exit(1);
}

const toSec = (msStr) => {
  const ms = Number(msStr);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round((ms / 1000) * 100) / 100;
};

const prNumber = process.env.PR_NUMBER ? Number(process.env.PR_NUMBER) : null;
const payload = {
  sha: process.env.GITHUB_SHA || '',
  timestamp: new Date().toISOString(),
  prNumber: Number.isInteger(prNumber) && prNumber > 0 ? prNumber : null,
};

if (mode === 'unit') {
  payload.unitSec = toSec(process.env.UNIT_DURATION_MS);
} else if (mode === 'coverage') {
  const summaryPath = 'coverage/coverage-summary.json';
  if (existsSync(summaryPath)) {
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
    const t = summary?.total ?? {};
    const pct = (k) => (typeof t[k]?.pct === 'number' && Number.isFinite(t[k].pct) ? t[k].pct : null);
    payload.coverage = {
      lines: pct('lines'),
      statements: pct('statements'),
      functions: pct('functions'),
      branches: pct('branches'),
    };
  }
} else if (mode === 'e2e') {
  payload.e2eSec = toSec(process.env.E2E_DURATION_MS);
} else {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}

writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
