# Load-performance audit — baseline (2026-11-16)

Baseline for Tasks 11 (app side) and 12 (generator hot path). Task 13 adds the "after" column.

## Method

- **Build:** `pnpm --filter @fantasy-maps/app build`, served by `vite preview` on :4173.
- **Browser:** Chrome 157 (desktop, Linux, 12 cores) driven by the chrome-devtools MCP, isolated
  browser context. Before every cold load the `fantasy-maps-studio` IndexedDB was deleted from a
  same-origin page with no open connection (`deleteDatabase` → `success`, `indexedDB.databases()`
  → `[]`), so each cold load starts with no saved settings, recipe or stage-timing history.
- **Instrumentation:** User Timing marks added in this task (`packages/app/src/lib/perf-marks.ts`).
  All marks are `fm:`-prefixed and their `startTime` is relative to navigation start:
  `fm:boot`, `fm:hydrated`, `fm:mounted` (main.ts); `fm:generate-posted`, `fm:worker-ready`
  (first worker reply), `fm:generated`, `fm:first-tiles` (store); plus `fm:stage:<stage>:start|end`
  marks and an `fm:stage:<stage>` measure for every worker `progress` event.
- **Browser numbers:** 5 cold loads of the default world (seed 2026, 32k cells), desktop 1440×900,
  no throttling, no tracing (tracing roughly doubles worker times, so traces were used only for
  attribution). Medians below.
- **Node numbers:** `pnpm vitest bench --run packages/generator/test/bench` (5 measured runs of
  `generateWorld({ worldSeed: 2026 })`, per-stage medians printed by the bench). The table uses
  the committed bench's run (total median 16.4 s, routes-economies 15.7 s). An earlier, quieter
  run of the same loop measured a total of 15.2 s and routes-economies 14.6 s.
- **Noise:** other vitest processes from parallel sessions were running on the machine during the
  browser runs; run 2 is visibly slower across the board (mount 862 ms). Medians absorb it.

## Baseline

### Cold load, desktop (5 runs, ms from navigation start unless noted)

| Metric | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | **Median** |
|---|---:|---:|---:|---:|---:|---:|
| `fm:boot` | 110 | 179 | 45 | 30 | 35 | **45** |
| `fm:hydrated` | 115 | 223 | 59 | 37 | 45 | **59** |
| `fm:mounted` | 446 | 1085 | 432 | 313 | 619 | **446** |
| `fm:generate-posted` | 571 | 1410 | 582 | 387 | 777 | **582** |
| worker boot (`worker-ready` − `generate-posted`) | 53 | 68 | 47 | 31 | 84 | **53** |
| `fm:generated` | 20045 | 26524 | 23381 | 23128 | 22945 | **23128** |
| **`fm:first-tiles` (time to map)** | 20896 | 27626 | 24171 | 23950 | 23716 | **23950** |
| first-contentful-paint | 672 | 1532 | 660 | 448 | 884 | **672** |

### Per-stage durations

Browser = worker-measured `elapsedMs` in the cold loads above (same 5 runs). Node = bench.

| Stage | Browser runs (ms) | **Browser median** | Share of time-to-map | Node median |
|---|---|---:|---:|---:|
| mesh | 338, 413, 385, 561, 739 | **413** | 1.7% | 159 |
| topology | 385, 302, 365, 558, 649 | **385** | 1.6% | 215 |
| climate-hydrology | 394, 314, 415, 724, 636 | **415** | 1.7% | 172 |
| biomes | 19, 15, 21, 50, 68 | **21** | 0.1% | 5 |
| settlements-polities | 115, 76, 120, 166, 224 | **120** | 0.5% | 79 |
| **routes-economies** | 17385, 22954, 20745, 19873, 19134 | **19873** | **83%** | 15718 |
| generateWorld total | | ≈21230 | 89% | 16424 |
| tile-pipeline | 552, 747, 535, 602, 474 | **552** | 2.3% | — |
| spatial-index | 223, 215, 158, 166, 144 | **166** | 0.7% | — |
| first-tiles (`first-tiles` − `generated`) | 851, 1102, 790, 822, 771 | **822** | 3.4% | — |
| climate (in-app climate change, 10 samples) | 453, 345, 179, 166, 138, 224, 183, 182, 137, 148 | **181** | — | — |
| remap (in-app rotate, 8 samples) | 52, 95, 82, 39, 55, 68, 45, 45 | **54** | — | — |

`DEFAULT_STAGE_WEIGHTS_MS` in `packages/app/src/lib/loading-progress.ts` now holds the browser
medians (the progress bar runs in the browser, so these are the weights it should use).

The browser's routes-economies (19.9 s) runs about 26% slower than node's (15.7 s): it is the
minified worker bundle on a loaded machine. The browser's share is what users see.

### Restore with replay (1 run)

Session with 9 recorded edits (5 climate changes, 4 rotations), then reload without clearing IDB:

| Metric | ms |
|---|---:|
| `fm:generate-posted` | 483 |
| base generate done (routes-economies end) | 20085 |
| `fm:generated` (after all 9 edits) | 25175 |
| `fm:first-tiles` | 25656 |
| replay cost (`generated` − base generate end) | **5090** |
| …of which tile-pipeline + spatial-index rebuilds for the 8 intermediate edits | **≈3660** |
| …climate (5×) + remap (4×) | ≈1100 |

### Bundles (`vite build`)

| Asset | Raw | gzip |
|---|---:|---:|
| `index-*.js` (main) | 249,085 B | 77.2 kB |
| `world.worker-*.js` | 247,339 B | 85.5 kB |
| `index-*.css` | 26,211 B | 4.9 kB |
| `index.html` | 5.7 kB | 1.9 kB |

Main-chunk composition (from a sourcemap build): app 73 kB, renderer 65 kB, svelte 45 kB,
**generator 34 kB (topology.ts 30 kB) + d3-delaunay 19 kB**, core 5.5 kB. The generator and
d3-delaunay code is on the main thread only for `TemplatePicker`'s `renderTemplatePreviewRgba`.

### External requests

| Request | Size | Cold fetch, Slow 4G |
|---|---:|---:|
| `fonts.googleapis.com/css2?family=Material+Symbols+Outlined…` (render-blocking stylesheet) | 737 B | — |
| Material Symbols woff2 (`fonts.gstatic.com`, full variable font) | **333,064 B** | **2.42 s** |
| for comparison: main JS / worker JS | 77 / 86 kB gz | 1.00 / 1.05 s |

The app uses about 23 icon names (`casino`, `check`, `chevron_left`, `close`, `device_thermostat`,
`elevation`, `error`, `expand_more`, `explore`, `info`, `landscape`, `layers`, `rainy`, `refresh`,
`rotate_90_degrees_cw`, `water`, plus route-type icons such as `train`, `sailing`, `route`,
`flight`, `kayaking`, `auto_awesome`) but downloads the whole font.

### Lighthouse and traces

- Lighthouse (the MCP runs every category except Performance): desktop and mobile both score
  Accessibility 100, Best Practices 100, SEO 83/82. The only failures are meta-description,
  robots.txt and llms.txt, none of which affects load.
- Desktop trace (no throttling): LCP 595 ms (a panel text node; TTFB 2 ms, render delay 593 ms),
  CLS 0.00. One main-thread long task of 418 ms at 51 ms (the Svelte mount), then 103 ms for
  `attachCanvas`. After that the main thread is idle while the worker runs one 43 s task.
- Mobile trace (4× CPU, Slow 4G, 412×915, assets revalidated from cache): LCP 1699 ms
  (TTFB 565 ms, render delay 1134 ms), CLS 0.00. RenderBlocking insight: the two stylesheets
  (app CSS + Google Fonts CSS) block render, estimated FCP/LCP saving 437 ms. At mobile width the
  atlas panel is collapsed, so `TemplatePicker` does not mount and `mounted` − `hydrated` falls
  from 373 ms (desktop) to 51 ms. CDP CPU throttling slows only the main thread, so the worker
  stage times on mobile match desktop and say nothing about a slow phone.
- The LCP element is UI text. The metric that matters for this app is `fm:first-tiles`.

## Where the time goes

Time to map on desktop is 23.95 s (median):

```
nav ──59── hydrated ──387── mounted ──136── generate-posted ──53── worker running
    ── generateWorld 21.2 s (routes-economies 19.9 s) ── tile-pipeline 0.55 ── spatial-index 0.17
    ── generated ── first-tiles 0.82 s ── map
```

### Inside routes-economies

From the desktop trace's worker CPU profile, resolved through the build's sourcemap. Shares are
of the 38.3 s the stage took under tracing.

| Function (file:line) | Inclusive | Self | Share |
|---|---:|---:|---:|
| `generateRoutes` (routes.ts:1244) | 36.5 s | | 95% |
| ├ `generateEngineeredRailRoutes` (rail.ts:1652) | 19.8 s | | 52% |
| │ ├ `findEngineeredRailPath` (rail.ts:709) A* | 14.5 s | 3.0 s | 38% |
| │ │ └ **rail `RailNetwork.wouldCrossExisting`** (rail.ts:560) | 9.8 s | 6.9 s | **26%** |
| │ ├ **`crossesBuiltCurves`** (rail.ts:1001) | 4.3 s | 2.9 s | **11%** |
| │ └ `computeStepCost` (rail.ts:737) | 1.0 s | 1.0 s | 3% |
| ├ `findLandPath` (routes.ts:748) A* | 11.4 s | | 30% |
| │ └ **road `wouldCrossExisting`** (routes.ts:540) | 9.4 s | 6.5 s | **24%** |
| ├ `findSeaPath` (routes.ts:1005) | 4.2 s | | 11% |
| └ **`findNearestCell`** (voronoi-geom.ts:147), via `segmentStaysOcean` (routes.ts:63), `findSafeOceanCrossing` (routes.ts:234), rail sampling (rail.ts:317/334) | 4.7 s | 4.3 s | **12%** |
| `segmentsProperlyCross2D` (rail.ts:340 / routes.ts:440), called from the crossing checks | | 4.7 / 3.0 s | (inside the above) |

Both `wouldCrossExisting` methods test a candidate A* edge against **every segment already
built** (`for (const seg of this.segments)`). Every edge relaxation pays O(segments), and the
network grows as routes are added. `crossesBuiltCurves` does the same linear scan over all smoothed
curve segments.

## Ranked hotspots and chosen fixes

Ranked by measured cost on time to map (desktop cold load, 23.95 s).

| # | Hotspot | Measured cost | Fix | Task | Expected gain |
|---:|---|---:|---|---|---|
| 1 | `wouldCrossExisting` linear scans (rail + road) | ≈50% of routes-economies ≈ **9.9 s** | Uniform-grid spatial hash of built segments in `RailNetwork` / the road network: add each segment to every bucket its bbox overlaps when it is appended. Query only buckets the candidate edge's bbox overlaps, de-duplicating by segment index. Keep the endpoint-sharing skip and `segmentsProperlyCross2D` exactly as they are. The result is a pure "does any segment cross" boolean, so visiting fewer non-candidate segments cannot change output. | 12 | −8 to −9 s (routes-economies ≈ 19.9 → ≈ 11 s) |
| 2 | `findNearestCell` from route sampling | ≈12% ≈ **2.4 s** | Memoise lookups per route-generation pass. `segmentStaysOcean` and `findSafeOceanCrossing` probe the same (lon, lat) samples, and ±eps probes, many times. Cache the cell keyed on the exact float pair (and the `Math.fround` pair for rail), only where the hint provably cannot change the answer (the function returns the exact global nearest after its grid verification, with deterministic tie-break). Otherwise pass a better hint. The golden test is the arbiter. | 12 | −1 to −2 s |
| 3 | `crossesBuiltCurves` linear scan | ≈11% ≈ **2.2 s** | Same grid index over `CurveSeg`s (append-only list). | 12 | −1.5 to −2 s |
| 4 | Restore replay rebuilds tiles for every intermediate edit | **≈3.7 s** per 9-edit restore (≈0.4 s per edit) | Worker skips `new TilePipeline` / `new SpatialQueryEngine` (and the `generated` post) for replay steps whose result is not shown. Either the store marks intermediate replay requests (`replay: true` on the posted edit, so the worker defers the build until the last one) or the worker builds lazily on the first `requestTile` / `hitTest` after a pipeline request. Keep the change additive in `world.worker.ts`. | 11 | −3.5 s on restore with 9 edits; scales with edit count |
| 5 | Generation starts late: mount + `TemplatePicker` previews + shader compile run before `generate` is posted | **582 ms** nav → `generate-posted`; `TemplatePicker` ≈ 290 ms of main thread (traced), shader link ≈ 74 ms (traced) | (a) Post `generate` from the store constructor / right after hydrate, before mount and `attachCanvas`. `attachCanvas` then only applies an already-arrived summary and camera. (b) Lazy-load `TemplatePicker` previews: dynamic `import()` of the preview renderer, rendered after first paint (idle callback) or in the worker. This also takes generator + d3-delaunay (≈53 kB raw, ≈21% of the main chunk) off the critical path. | 11 | −450 to −500 ms on time to map (desktop); main chunk −≈53 kB raw |
| 6 | Worker script fetched only after main JS has run | 1.05 s on Slow 4G cold (≈0 on localhost) | `<link rel="modulepreload">` (or create the `Worker` in `main.ts` before hydrate) so the worker chunk downloads in parallel with the main chunk. Comes for free if 5(a) creates the worker earliest. | 11 | up to −1 s on slow networks |
| 7 | Material Symbols full font | 333 kB woff2, 2.42 s on Slow 4G; render-blocking cross-origin CSS | Request only the used glyphs with `&icon_names=` (sorted list of every icon name in `src/`, including names built in script such as route-type icons), add `&display=block`, and `<link rel="preload" as="style">` the CSS. Self-host the subset if the API can't serve it. Not on the time-to-map path, but it is the largest download and delays icons and FCP on mobile. | 11 | −≈320 kB; icons ≈2 s sooner on Slow 4G; part of the 437 ms render-blocking estimate |
| 8 | First tiles after `generated` | **822 ms** | Worker is saturated in this window: 6 back-to-back tile jobs cover ≈99% of the 1.2 s traced window; terrain rasterisation (`terrain-tile.ts`) is 65% of it. Raising `MAX_CONCURRENT_TILE_REQUESTS` would not help. A viewport-first order at the target zoom might bring the first visible paint forward by one or two tiles. | 11 (optional) | ≤ 0.3 s; skip if Task 11's re-measure shows no change |
| 9 | tile-pipeline + spatial-index construction | 552 + 166 ms (3%) | Below the ~10% stop threshold. | — | skip |
| 10 | mesh, topology, climate-hydrology, biomes, settlements-polities | 413 / 385 / 415 / 21 / 120 ms (each < 2%) | Below the ~10% stop threshold. | — | skip |

### Expected result

- Task 12 (#1–#3): routes-economies ≈ 19.9 s → ≈ 7–9 s in the browser. Time to map ≈ 24 s → ≈ 11–13 s.
- Task 11 (#4–#8): −0.5 s on every cold load, −3.5 s on a 9-edit restore, −1 s worker and
  −2 s icons on slow networks, −53 kB from the main chunk.
- Even then, routes-economies stays the largest stage. If it is still above ~10 s after #1–#3,
  profile again: the A* step cost (`computeStepCost`) and `segmentsProperlyCross2D` call counts
  are next.

### Task 12 rules (repeat of the plan)

Change only performance characteristics. Keep the PRNG draw order, the floating-point
accumulation order, and the order in which A* sees neighbours. `golden-determinism.test.ts` must
pass unchanged after every change.

## Reproduce

```sh
pnpm vitest bench --run packages/generator/test/bench         # node per-stage medians
pnpm --filter @fantasy-maps/app build && pnpm --filter @fantasy-maps/app preview
# In DevTools, after deleting the 'fantasy-maps-studio' IndexedDB from a same-origin page:
#   performance.getEntriesByType('mark').filter(m => m.name.startsWith('fm:'))
#   performance.getEntriesByType('measure').filter(m => m.name.startsWith('fm:stage:'))
```
