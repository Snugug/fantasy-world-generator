import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [historyPath, unitPath, e2ePath] = process.argv.slice(2);
if (!historyPath || !unitPath || !e2ePath) {
  console.error('Usage: node append-metrics.mjs <history.json> <unit.json> <e2e.json>');
  process.exit(1);
}

const MAX_RUNS = 30;
const unit = JSON.parse(readFileSync(unitPath, 'utf8'));
const e2e = JSON.parse(readFileSync(e2ePath, 'utf8'));

const history = existsSync(historyPath)
  ? JSON.parse(readFileSync(historyPath, 'utf8'))
  : { runs: [] };

if (!Array.isArray(history.runs)) history.runs = [];

const entry = {
  sha: typeof unit.sha === 'string' ? unit.sha : '',
  timestamp: typeof unit.timestamp === 'string' ? unit.timestamp : new Date().toISOString(),
  coverage: {
    lines: typeof unit.coverage?.lines === 'number' ? unit.coverage.lines : null,
    statements: typeof unit.coverage?.statements === 'number' ? unit.coverage.statements : null,
    functions: typeof unit.coverage?.functions === 'number' ? unit.coverage.functions : null,
    branches: typeof unit.coverage?.branches === 'number' ? unit.coverage.branches : null,
  },
  timings: {
    unitSec: typeof unit.unitSec === 'number' ? unit.unitSec : null,
    e2eSec: typeof e2e.e2eSec === 'number' ? e2e.e2eSec : null,
  },
};

history.runs = history.runs.filter((r) => r.sha !== entry.sha);
history.runs.push(entry);
if (history.runs.length > MAX_RUNS) {
  history.runs = history.runs.slice(-MAX_RUNS);
}

writeFileSync(historyPath, `${JSON.stringify(history, null, 2)}\n`);
