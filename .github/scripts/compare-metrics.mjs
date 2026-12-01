import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { loadMetricsDir } from './load-metrics.mjs';

export const COMMENT_MARKER = '<!-- ci-metrics-regression -->';

const finiteNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export function stats(values) {
  const n = values.length;
  if (n === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return {
    n,
    mean,
    sd: Math.sqrt(variance),
    max: Math.max(...values),
    p20: percentile(values, 0.2),
  };
}

export function evaluateMetrics(historyRuns, prMetrics) {
  const rows = [];
  let hasRegression = false;

  const covKeys = [
    ['lines', 'Coverage (lines)'],
    ['branches', 'Coverage (branches)'],
    ['functions', 'Coverage (functions)'],
    ['statements', 'Coverage (statements)'],
  ];

  for (const [key, label] of covKeys) {
    const current = finiteNum(prMetrics?.coverage?.[key]);
    if (current === null) continue;
    const baseline = historyRuns.map((r) => finiteNum(r?.coverage?.[key])).filter((v) => v !== null);
    const s = stats(baseline);
    if (!s) continue;

    const delta = current - s.mean;
    const stepThreshold = s.n >= 5 ? Math.max(2 * s.sd, 0.1) : 0.1;
    const stepRegressed = delta <= -stepThreshold;
    const driftRegressed = current < s.mean && s.max - current >= 0.25;
    const status = stepRegressed ? 'Regression' : driftRegressed ? 'Drift' : 'OK';
    if (status !== 'OK') hasRegression = true;

    rows.push({
      label,
      baseline: `${s.mean.toFixed(2)}% (peak ${s.max.toFixed(2)}%, σ=${s.sd.toFixed(2)}%, n=${s.n})`,
      current: `${current.toFixed(2)}%`,
      delta: `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} pp`,
      status,
    });
  }

  const timingSpecs = [
    ['unitSec', 'Unit tests', finiteNum(prMetrics?.timings?.unitSec)],
    ['e2eSec', 'Playwright E2E (total)', finiteNum(prMetrics?.timings?.e2eSec)],
  ];

  for (const [key, label, current] of timingSpecs) {
    if (current === null) continue;
    const baseline = historyRuns.map((r) => finiteNum(r?.timings?.[key])).filter((v) => v !== null);
    const s = stats(baseline);
    if (!s) continue;

    const delta = current - s.mean;
    const stepThreshold =
      s.n >= 5 ? Math.max(2 * s.sd, s.mean * 0.05, 2) : Math.max(s.mean * 0.1, 3);
    const stepRegressed = delta >= stepThreshold;
    const driftThreshold = Math.max(s.p20 * 0.1, 5);
    const driftRegressed = current > s.mean && current - s.p20 >= driftThreshold;
    const status = stepRegressed ? 'Regression' : driftRegressed ? 'Drift' : 'OK';
    if (status !== 'OK') hasRegression = true;

    rows.push({
      label,
      baseline: `${s.mean.toFixed(1)}s (p20 ${s.p20.toFixed(1)}s, σ=${s.sd.toFixed(1)}s, n=${s.n})`,
      current: `${current.toFixed(1)}s`,
      delta: `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}s`,
      status,
    });
  }

  const tableLines = [
    '| Metric | Baseline (`main`) | PR | Delta | Status |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.label} | ${r.baseline} | ${r.current} | ${r.delta} | ${r.status} |`),
  ].join('\n');

  const heading = hasRegression
    ? '### CI Metrics Regression Detected\n\nStatistically significant decrease or cumulative drift in coverage or test performance compared to recent `main` runs:'
    : '### CI Metrics Regression Resolved\n\nCoverage and test performance are back within expected `main` baseline bounds:';

  return {
    hasRegression,
    prNumber: Number.isInteger(prMetrics?.prNumber) ? prMetrics.prNumber : null,
    commentBody: `${COMMENT_MARKER}\n${heading}\n\n${tableLines}\n`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [historyPath, metricsDir, outPath] = process.argv.slice(2);
  if (!historyPath || !metricsDir || !outPath) {
    console.error('Usage: node compare-metrics.mjs <history.json> <metrics-dir> <out.json>');
    process.exit(1);
  }
  const history = existsSync(historyPath) ? JSON.parse(readFileSync(historyPath, 'utf8')) : { runs: [] };
  const prMetrics = loadMetricsDir(metricsDir);
  if (!prMetrics) {
    console.error(`Metrics directory not found: ${metricsDir}`);
    process.exit(1);
  }
  const result = evaluateMetrics(Array.isArray(history.runs) ? history.runs : [], prMetrics);
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
}
