// Times the TypeScript reference generator on one world (run under `node --cpu-prof` to profile).
import { generateWorld } from '../../generator/src/index.js';

const seed = Number(process.argv[2] ?? 2026);
const t0 = performance.now();
generateWorld({ worldSeed: seed, template: 'continents' }, {
  onProgress: (e) => {
    if (e.phase === 'end') console.log(e.stage, Math.round(performance.now() - t0), 'ms');
  },
});
console.log('total', Math.round(performance.now() - t0), 'ms');
