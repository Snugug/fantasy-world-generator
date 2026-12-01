import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const finiteNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function loadMetricsDir(dir) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  let sha = '';
  let timestamp = new Date().toISOString();
  let prNumber = null;
  let unitSec = null;
  let coverage = { lines: null, statements: null, functions: null, branches: null };
  let e2eTotal = 0;
  let e2eCount = 0;

  for (const file of files) {
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (!sha && typeof data.sha === 'string') sha = data.sha;
    if (typeof data.timestamp === 'string') timestamp = data.timestamp;
    if (prNumber === null && Number.isInteger(data.prNumber) && data.prNumber > 0) {
      prNumber = data.prNumber;
    }
    if (finiteNum(data.unitSec) !== null) unitSec = data.unitSec;
    if (data.coverage && typeof data.coverage === 'object') {
      for (const k of ['lines', 'statements', 'functions', 'branches']) {
        const v = finiteNum(data.coverage[k]);
        if (v !== null) coverage[k] = v;
      }
    }
    if (finiteNum(data.e2eSec) !== null) {
      e2eTotal += data.e2eSec;
      e2eCount += 1;
    }
  }

  return {
    sha,
    timestamp,
    prNumber,
    coverage,
    timings: {
      unitSec,
      e2eSec: e2eCount > 0 ? Math.round(e2eTotal * 100) / 100 : null,
    },
  };
}
