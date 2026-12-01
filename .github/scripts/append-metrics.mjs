import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { loadMetricsDir } from './load-metrics.mjs';

const [historyPath, metricsDir] = process.argv.slice(2);
if (!historyPath || !metricsDir) {
  console.error('Usage: node append-metrics.mjs <history.json> <metrics-dir>');
  process.exit(1);
}

const MAX_RUNS = 30;
const loaded = loadMetricsDir(metricsDir);
if (!loaded) {
  console.error(`Metrics directory not found: ${metricsDir}`);
  process.exit(1);
}

const history = existsSync(historyPath)
  ? JSON.parse(readFileSync(historyPath, 'utf8'))
  : { runs: [] };

if (!Array.isArray(history.runs)) history.runs = [];

const entry = {
  sha: loaded.sha,
  timestamp: loaded.timestamp,
  coverage: loaded.coverage,
  timings: loaded.timings,
};

history.runs = history.runs.filter((r) => r.sha !== entry.sha);
history.runs.push(entry);
if (history.runs.length > MAX_RUNS) {
  history.runs = history.runs.slice(-MAX_RUNS);
}

writeFileSync(historyPath, `${JSON.stringify(history, null, 2)}\n`);
