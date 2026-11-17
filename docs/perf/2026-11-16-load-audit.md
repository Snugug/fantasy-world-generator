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

| # | Hotspot | Path | Measured cost | Fix | Task | Expected gain |
|---:|---|---|---:|---|---|---|
| 1 | `wouldCrossExisting` linear scans (rail + road) | cold + restore | ≈50% of routes-economies ≈ **9.9 s** | Uniform-grid spatial hash of built segments in `RailNetwork` / the road network: add each segment to every bucket its bbox overlaps when it is appended. Query only buckets the candidate edge's bbox overlaps, de-duplicating by segment index. Keep the endpoint-sharing skip and `segmentsProperlyCross2D` exactly as they are. The result is a pure "does any segment cross" boolean, so visiting fewer non-candidate segments cannot change output. | 12 | −8 to −9 s (routes-economies ≈ 19.9 → ≈ 11 s) |
| 2 | `findNearestCell` from route sampling | cold + restore | ≈12% ≈ **2.4 s** | Memoise lookups per route-generation pass. `segmentStaysOcean` and `findSafeOceanCrossing` probe the same (lon, lat) samples, and ±eps probes, many times. Cache the cell keyed on the exact float pair (and the `Math.fround` pair for rail), only where the hint provably cannot change the answer (the function returns the exact global nearest after its grid verification, with deterministic tie-break). Otherwise pass a better hint. The golden test is the arbiter. | 12 | −1 to −2 s |
| 3 | `crossesBuiltCurves` linear scan | cold + restore | ≈11% ≈ **2.2 s** | Same grid index over `CurveSeg`s (append-only list). | 12 | −1.5 to −2 s |
| 4 | Restore replay rebuilds tiles for every intermediate edit | restore | **≈3.7 s** per 9-edit restore (≈0.4 s per edit) | Worker skips `new TilePipeline` / `new SpatialQueryEngine` (and the `generated` post) for replay steps whose result is not shown. Either the store marks intermediate replay requests (`replay: true` on the posted edit, so the worker defers the build until the last one) or the worker builds lazily on the first `requestTile` / `hitTest` after a pipeline request. Keep the change additive in `world.worker.ts`. | 11 | −3.5 s on restore with 9 edits; scales with edit count |
| 5 | Generation starts late: mount + `TemplatePicker` previews + shader compile run before `generate` is posted | cold | **582 ms** nav → `generate-posted`; `TemplatePicker` ≈ 290 ms of main thread (traced), shader link ≈ 74 ms (traced) | (a) Post `generate` from the store constructor / right after hydrate, before mount and `attachCanvas`. `attachCanvas` then only applies an already-arrived summary and camera. (b) Lazy-load `TemplatePicker` previews: dynamic `import()` of the preview renderer, rendered after first paint (idle callback) or in the worker. This also takes generator + d3-delaunay (≈53 kB raw, ≈21% of the main chunk) off the critical path. | 11 | −450 to −500 ms on time to map (desktop); main chunk −≈53 kB raw |
| 6 | Worker script fetched only after main JS has run | slow-network | 1.05 s on Slow 4G cold (≈0 on localhost) | `<link rel="modulepreload">` (or create the `Worker` in `main.ts` before hydrate) so the worker chunk downloads in parallel with the main chunk. Comes for free if 5(a) creates the worker earliest. | 11 | up to −1 s on slow networks |
| 7 | Material Symbols full font | slow-network | 333 kB woff2, 2.42 s on Slow 4G; render-blocking cross-origin CSS | Request only the used glyphs with `&icon_names=` (sorted list of every icon name in `src/`, including names built in script such as route-type icons), add `&display=block`, and `<link rel="preload" as="style">` the CSS. Self-host the subset if the API can't serve it. Not on the time-to-map path, but it is the largest download and delays icons and FCP on mobile. | 11 | −≈320 kB; icons ≈2 s sooner on Slow 4G; part of the 437 ms render-blocking estimate |
| 8 | First tiles after `generated` | cold | **822 ms** | Worker is saturated in this window: 6 back-to-back tile jobs cover ≈99% of the 1.2 s traced window; terrain rasterisation (`terrain-tile.ts`) is 65% of it. Raising `MAX_CONCURRENT_TILE_REQUESTS` would not help. A viewport-first order at the target zoom might bring the first visible paint forward by one or two tiles. | 11 (optional) | ≤ 0.3 s; skip if Task 11's re-measure shows no change |
| 9 | tile-pipeline + spatial-index construction | cold + restore | 552 + 166 ms (3%) | Below the ~10% stop threshold. | — | skip |
| 10 | mesh, topology, climate-hydrology, biomes, settlements-polities | cold + restore | 413 / 385 / 415 / 21 / 120 ms (each < 2%) | Below the ~10% stop threshold. | — | skip |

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

## After Task 11 (app side, hotspots #4–#8)

### Method

Same build and browser as the baseline (`vite build`, served by `vite preview`, Chrome 157 via the
DevTools MCP, 1440×900). Each build was served from its own directory and port, so before and
after could be measured side by side in the same window.

- **Cold desktop:** before every run an init script deleted the `fantasy-maps-studio` IndexedDB
  before any app script ran (`deleteDatabase` → `success` on every run). No throttling. 3 runs per
  build, all in one quiet window (other sessions' test runs had finished), medians below.
- **Slow network:** a fresh isolated browser context per run (cold HTTP cache and empty IndexedDB),
  DevTools "Slow 4G", 3 runs per build.
- **Restore:** one session with 9 recorded edits (5 climate changes and 4 rotations, alternating),
  then 3 reloads without clearing IndexedDB.
- The machine was shared and generation time swings by several seconds between runs
  (routes-economies 15–20 s in the quiet window). `fm:first-tiles` therefore moves mostly with
  generation noise. To compare the app's own overhead, the table also gives
  **time-to-map overhead** = `fm:first-tiles` − the sum of the worker-reported stage durations
  (mesh … spatial-index): the part of time to map that is not the worker computing.

### Decisions

| # | Path | Decision | Change |
|---:|---|---|---|
| 5 | cold | **Applied** (2 commits) | (b) `perf(app): render template previews lazily, off the mount path`; (a) `perf(app): post generate from the store constructor` |
| 8 | cold | **Skipped** | none; see below |
| 4 | restore | **Applied** | `perf(app): build tiles once per restore, not once per replayed edit` |
| 6 | slow-network | **Skipped** | none; see below |
| 7 | slow-network | **Applied** | `perf(app): request only the Material Symbols glyphs the app uses` |
| — | cold | **Skipped**: lazy-loading `BiomeInfoPopover` (brief candidate) | none. Building without it shrinks the main chunk by only 2.0 kB raw / 0.34 kB gzip (196.66 → 194.65 kB raw, 58.69 → 58.35 kB gzip), and it renders a static list, so a dynamic `import()` would cost an extra request for no measurable gain |

### #5 Generation start (cold)

Two causes, both measured. Chrome starts a dedicated worker only after the main thread is idle,
so any main-thread long task between `new Worker()` and the end of mount delays the worker itself,
not just the `generate` message:

1. `TemplatePicker` rendered all 14 previews synchronously during mount. They now render from a
   dynamically imported chunk, one per idle callback, after the worker's first reply. The main
   chunk drops from 249.1 to 196.1 kB raw (77.2 → 58.5 kB gzip); the previews chunk is 55.2 kB.
2. `generate` was posted from `attachCanvas`, after mount and after the WebGL setup. The store now
   posts it (or the restore replay) from its constructor, which runs right after hydrate.
   `MapViewport` attaches the canvas once the worker has replied (1 s fallback), so the WebGL
   setup no longer blocks the worker's start. A world that finishes before the canvas exists is
   kept and applied by `attachCanvas`.

Tried and dropped: creating the worker in `main.ts` before hydrate. It made no difference
(`worker-ready` 194 vs 183 ms, 1 run each) because the worker still waits for the main thread to
go idle after mount.

| Metric (median of 3, ms) | Baseline | + lazy previews | + generate in constructor |
|---|---:|---:|---:|
| `fm:mounted` | 285 | 82 | 107 |
| `fm:generate-posted` | 375 | 174 | **83** |
| `fm:worker-ready` (worker running) | 403 | 198 | **130** |
| first-contentful-paint | 428 | 236 | **160** |
| time-to-map overhead | 1175 | 994 | **943** |
| `fm:first-tiles` − `fm:generated` | 773 | 789 | 789 |
| `fm:first-tiles` (generation noise dominates) | 18900 | 18683 | 18739 |

Runs: baseline `worker-ready` 348 / 412 / 403, overhead 1130 / 1327 / 1175; lazy previews 200 /
198 / 196, overhead 981 / 1049 / 994; constructor 102 / 145 / 130, overhead 943 / 943 / 919.

Result: the worker starts ≈270 ms earlier and time-to-map overhead falls by ≈230 ms. That is below
the audit's −450 to −500 ms estimate, because this window's baseline mount took 285 ms rather than
the audit's 446 ms; the delay that remains is mostly hydrate plus worker boot.

### #8 First tiles (cold): skipped

The renderer requests only `camera.visibleTiles(z)` at the camera's zoom (`map-renderer.ts`
`renderFrame`), so every queued tile already intersects the viewport at the target zoom. A
"viewport-first" order cannot remove work, and `fm:first-tiles` waits for the whole queue. The
audit's trace shows the worker busy for ≈99% of this window, so raising
`MAX_CONCURRENT_TILE_REQUESTS` would only queue more work in the worker. Re-measured
`fm:first-tiles` − `fm:generated` medians: 773 ms (baseline), 789 and 789 ms after the other
fixes, so the window is unchanged and stays at about one worker's worth of tile work. No change
made.

### #4 Restore replay (restore)

The edit count: the audit's restore session had **9** edits (5 climate, 4 rotate). With 9 edits the
worker built tiles and the spatial index **10** times (base generate + each edit), and only the last
build was shown, so **9** builds were wasted (the audit's "8 intermediate edits" missed the base
generate's build). Re-measured below with the same 9-edit mix.

Fix: `replaySteps` (`persistence/replay.ts`) marks every step but the last with `deferBuild`. The
worker still applies every step in order (so the world is identical), skips `TilePipeline` and
`SpatialQueryEngine` for deferred steps and replies `replayed`. The store treats `replayed` like an intermediate `generated`.

**Target (checkable):** exactly one `fm:stage:tile-pipeline` and one `fm:stage:spatial-index`
measure per restore for any edit count (`performance.getEntriesByName('fm:stage:tile-pipeline')
.length === 1` after a restore). `test/replay-steps.test.ts` checks the same for 1, 2, 9 and 64
edits.

| Metric (9-edit restore, median of 3) | Before | After |
|---|---:|---:|
| tile-pipeline builds | 10 | **1** |
| spatial-index builds | 10 | **1** |
| replay cost (`fm:generated` − routes-economies end), ms | 5657 | **2168** |
| `fm:first-tiles` − routes-economies end, ms | 6515 | **3174** |

Runs: replay cost 5503 / 5657 / 5710 before, 1640 / 2168 / 2402 after. The world is the same:
before and after both restore "8 realms · 51 settlements · 67 rivers" with bounds
`-16.297,-35.773,16.297,-19.624`, matching the pre-reload session. The rest of the replay cost is
the edits themselves (climate ≈150–300 ms × 5, remap ≈45–100 ms × 4) plus the one build.

### #6 Worker download (slow network): skipped

Tried `<link rel="modulepreload" as="worker">` for the worker chunk (a build plugin). Chrome
downloads it in parallel, but on Slow 4G both chunks share the same bandwidth, so the main chunk
arrives later:

| Slow 4G, fresh context (median of 3, ms) | No preload | Preload |
|---|---:|---:|
| `fm:boot` (main chunk ran) | 1582 | 1927 (+345) |
| `fm:worker-ready` | 2963 | 2594 (−369) |
| first-contentful-paint | 2058 (2 runs) | 2196 (2 runs) |

The preload moves the worker ≈0.37 s earlier on a ≈17–20 s generation (≈2%) but delays the UI shell
by ≈0.35 s. `fetchpriority="low"` made no difference (`worker-ready` 2546, `boot` 1889). Under
`vite preview` (`Cache-Control: no-cache`) the worker also revalidates the preloaded response,
which costs one round trip. Not applied: the UI shell matters more than 2% of time to map. With
immutable caching on a real host the trade-off may change, so it is worth re-checking after
deployment.

### #7 Material Symbols subset (slow network)

`index.html` now requests `&icon_names=<29 names>&display=block`. The list is generated by
`node scripts/icon-names.mjs`, which reads every `material-symbols-outlined` element in `src/`,
including names chosen in script (`{open ? 'expand_less' : 'expand_more'}`, `{rt.icon}` via the
file's `icon: '…'` properties, `{STATUS_ICON[status]}` via that object). It throws on an icon
expression it cannot resolve. `test/icon-names.test.ts` fails if `index.html`'s list differs from
the generated one. The script found 29 names; the audit's estimate of 23 missed `check_circle`,
`expand_less`, `location_city`, `lock`, `lock_open`, `progress_activity` and
`radio_button_unchecked`. In the browser all 29 render as ligatures (canvas `measureText` 20 px
wide at 20 px) and an unlisted name (`home`) does not (80 px), so the subset is complete.

Not applied: `<link rel="preload" as="style">` for the font CSS. The stylesheet is already in
`<head>`; the trace shows it requested at 11 ms, together with the main chunk, so a preload could
not start it earlier.

| Slow 4G, fresh context (median of 3) | Full font | Subset |
|---|---:|---:|
| woff2 size | 333,064 B | **4,608 B** |
| icon font loaded (ms) | 4822 | **2484** |
| first-contentful-paint (ms) | 1964 | 1872 |

### Summary

| Path | Before | After |
|---|---|---|
| cold, desktop | worker running at 403 ms; overhead 1175 ms | worker running at 130 ms; overhead 943 ms; main chunk −53 kB |
| restore (9 edits) | 10 tile/index builds; replay 5.66 s | 1 build; replay 2.17 s |
| slow network | icon font 333 kB, loaded at 4.8 s | 4.6 kB, loaded at 2.5 s |

## After Task 12 (generator hot path, hotspots #1–#3 and one more)

### Method

- **Node bench:** `pnpm vitest bench --run packages/generator/test/bench` (5 measured runs of
  `generateWorld({ worldSeed: 2026 })`, per-stage medians), run once on the baseline commit and
  once after each kept change. Same machine, same Node 26, quieter than the audit's browser runs.
- **Profiles:** `node --cpu-prof` on an esbuild bundle of a script that calls
  `generateWorld({ worldSeed: 2026 })` once, taken before each change. Function times below are
  inclusive and overlap (callers include callees), so they do not add up.
- **Output check:** every change was checked first with `hashWorldState` of the seed-2026 world
  (`563a6fb1…` before and after every change), then with
  `golden-determinism.test.ts` (fixture untouched) and the full `pnpm test`.

### Changes

| # | Commit | What | routes-economies (node bench median) |
|---:|---|---|---:|
| — | baseline | | 15932 ms |
| 1 | `perf(generator): routes-economies grid-index rail and road crossing checks` | New `segment-grid.ts`: an append-only uniform grid of built segments (cell = 2 × mean node spacing over the node bbox, ≤ 512 × 512). `wouldCrossExisting` (rail and road) tests only segments in the buckets the candidate edge's bbox overlaps. | 6338 ms |
| 2 | `perf(generator): routes-economies cache safe ocean crossings per half-edge` | Replaces the audit's `findNearestCell` memo (dropped, see below). `findSeaPath` and the ocean-component flood ask `findSafeOceanCrossing(u, v)` for the same half-edges on every sea search; its truthiness is now cached per half-edge for the pass (`Int8Array`, like the existing `dryHalfEdge` cache for land). | 5007 ms |
| 3 | `perf(generator): routes-economies grid-index built rail curve crossing checks` | `crossesBuiltCurves` uses the same grid over the smoothed `CurveSeg`s. | 3051 ms |
| — | `perf(generator): routes-economies flag built rail edges per half-edge in rail A*` | Stop-rule pass. Rail A* checked `edges.has(edgeKey(a, b))` (a string build + Set lookup) 3–4 times per relaxation. `PlanarRailGraphState` now also keeps a `Uint8Array` flag per mesh half-edge, set for both directions whenever an edge enters `edges`; the A* loop, `computeStepCost` and `wouldCrossExisting` read the flag. | 2619 ms |

Why the grid is exact: both `segmentsProperlyCross2D` versions return false when the two
bounding boxes are disjoint (inclusive test). Bucket indices come from a monotone, clamped map of
x and y, so two boxes that overlap, even only on a boundary, share at least one bucket. The
query box is also padded by 1e-6 (more than the 1e-8 endpoint epsilon). Segments with
non-finite coordinates or that cover more than 64 buckets go to a list that every query tests,
and a query covering more than 64 buckets scans every segment. Every caller (`wouldCrossExisting`
×2, `crossesBuiltCurves`) only asks "does any segment cross?": no side effects, no count and no
use of which segment crossed. So the order in which candidates are tested cannot change the
result, and the endpoint-sharing skip and the crossing tests are unchanged.
`test/segment-grid.test.ts` compares the grid with a linear scan on 3000 random queries,
including segments snapped to bucket boundaries and segments outside the grid bounds.

### Before / after (node bench medians, ms)

| Stage | Before | After | After / before |
|---|---:|---:|---:|
| mesh | 141 | 127 | 0.90 |
| topology | 189 | 166 | 0.88 |
| climate-hydrology | 161 | 145 | 0.90 |
| biomes | 4 | 4 | 1.00 |
| settlements-polities | 58 | 64 | 1.10 |
| **routes-economies** | **15932** | **2619** | **0.164** |
| total | 16443 | 3103 | 0.189 |

Only routes-economies code changed. The other stages move by run-to-run noise (±10%).

Profile after the last change (one profiled run, routes-economies ≈ 2.7 s): rail A*
(`findEngineeredRailPath`) ≈ 0.9 s inclusive, `findNearestCell` ≈ 0.8 s spread over five callers
(none above ≈ 0.25 s), `hasDryCellCrossing` ≈ 0.6 s (already cached per half-edge: this is the
first evaluation of each one), `findSeaPath` ≈ 0.36 s. The crossing checks are now ≈ 0.2 s in
total (`crossesAny` ≈ 0.15 s, rail `wouldCrossExisting` ≈ 0.19 s inclusive).

### Tried and dropped

- **#2 as written: memoise `findNearestCell`.** Instrumented first: 24.2 M calls per world, 4.9 M
  distinct `(lon, lat, hint)` triples and 4.7 M distinct `(lon, lat)` pairs. The result depends on
  the hint in principle (the walk start decides near-ties within 1e-14), so only a triple key is
  exact. An unbounded map would hold ≈ 5 M entries in the worker; a direct-mapped cache of 2^20
  triples (≈ 24 MB) hit only 51% and made routes-economies **slower** (≈ 7.0 s vs ≈ 5.0 s per
  run), although output was identical. Dropped. Caching one level up (`findSafeOceanCrossing` per
  half-edge, change 2) removes most of the repeated lookups instead.
- **`Uint8Array` node flags in rail A*** (replacing `railState.nodes.has` in the A* loop and
  `computeStepCost`). Output identical, gain ≈ 2% of routes-economies (median of 3 runs 2062 vs
  2107 ms). Below the ≈ 5% stop threshold; dropped.
- Not tried, each below ≈ 5% of routes-economies in the last profile: the remaining string
  `edgeKey` lookup in rail A* (only the hijack check), `getCellSpatialGrid`'s per-call cache
  check in `findNearestCell` (≈ 0.08 s), and `MinHeap.pop` (≈ 0.1 s). `hasDryCellCrossing` and
  the remaining `findNearestCell` calls are first evaluations; removing them would need a
  different sampling scheme, which changes output.

### Progress weights

`DEFAULT_STAGE_WEIGHTS_MS` (`packages/app/src/lib/loading-progress.ts`): each generator stage's
browser median from the baseline × that stage's node bench ratio after / before (table above),
rounded. App-side stages (tile-pipeline, spatial-index, first-tiles, climate, remap) are
unchanged. Task 13 replaces these with browser measurements.

| Stage | Baseline browser median | × ratio | New weight |
|---|---:|---:|---:|
| mesh | 413 | 0.90 | 372 |
| topology | 385 | 0.88 | 338 |
| climate-hydrology | 415 | 0.90 | 374 |
| biomes | 21 | 1.00 | 21 |
| settlements-polities | 120 | 1.10 | 132 |
| routes-economies | 19873 | 0.164 | 3267 |

Expected in the browser (Task 13 to confirm): routes-economies ≈ 19.9 s → ≈ 3.3 s, time to map
≈ 24 s → ≈ 7–8 s.

## Reproduce

```sh
pnpm vitest bench --run packages/generator/test/bench         # node per-stage medians
pnpm --filter @fantasy-maps/app build && pnpm --filter @fantasy-maps/app preview
# In DevTools, after deleting the 'fantasy-maps-studio' IndexedDB from a same-origin page:
#   performance.getEntriesByType('mark').filter(m => m.name.startsWith('fm:'))
#   performance.getEntriesByType('measure').filter(m => m.name.startsWith('fm:stage:'))
```

## After (Task 13): final browser measurements

### Method

Same as the baseline: `pnpm --filter @fantasy-maps/app build` (via `pnpm build`), `vite preview` on
:4173, Chrome 157 desktop 1440×900 through the DevTools MCP, isolated browser context, no
throttling, `fantasy-maps-studio` IndexedDB deleted by an init script before every cold load (each
run shows a full generate, so no restore was involved). 5 cold loads, medians. Before measuring,
`pnpm test` (249 tests, golden hashes included) and `pnpm test:e2e` (8 tests) had passed and no
other test run of this repo was active. Another session's dev server was open on :4317 and run 1
(quiet) is visibly faster than runs 2–5 (routes-economies 3287 ms vs 4468–5099 ms); the load
average was 4.9 at the end. The medians include that noise, so they are conservative.

### Cold load, desktop (5 runs, ms from navigation start)

| Metric | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Baseline median | **After median** |
|---|---:|---:|---:|---:|---:|---:|---:|
| `fm:boot` | 39 | 34 | 37 | 35 | 39 | 45 | **37** |
| `fm:hydrated` | 41 | 37 | 43 | 40 | 45 | 59 | **41** |
| `fm:mounted` | 60 | 48 | 54 | 51 | 61 | 446 | **54** |
| `fm:generate-posted` | 46 | 40 | 46 | 43 | 50 | 582 | **46** |
| `fm:worker-ready` | 88 | 68 | 75 | 72 | 77 | 635 (generate-posted + worker boot 53) | **75** |
| `fm:generated` | 4739 | 6038 | 6211 | 6874 | 6471 | 23128 | **6211** |
| **`fm:first-tiles` (time to map)** | 5636 | 7343 | 7526 | 8209 | 7712 | 23950 | **7526** |
| first-contentful-paint | 132 | 112 | 120 | 124 | 120 | 672 | **120** |

### Per-stage durations (browser, worker-measured ms)

| Stage | Runs | Baseline median | **After median** |
|---|---|---:|---:|
| mesh | 211, 226, 234, 223, 205 | 413 | **223** |
| topology | 212, 205, 243, 208, 248 | 385 | **212** |
| climate-hydrology | 208, 228, 219, 199, 246 | 415 | **219** |
| biomes | 9, 13, 11, 11, 15 | 21 | **11** |
| settlements-polities | 61, 68, 75, 75, 66 | 120 | **68** |
| **routes-economies** | 3287, 4478, 4468, 5099, 4581 | 19873 | **4478** |
| tile-pipeline | 516, 575, 694, 731, 823 | 552 | **694** |
| spatial-index | 137, 167, 183, 245, 202 | 166 | **183** |
| first-tiles (`first-tiles` − `generated`) | 897, 1305, 1315, 1335, 1241 | 822 | **1305** |
| climate (9-edit restore, 5 samples) | 142, 112, 96, 93, 92 | 181 | **96** |
| remap (9-edit restore, 4 samples) | 48, 29, 28, 27 | 54 | **29** |

The mesh … settlements stages are about 45% faster than the baseline's browser numbers even though
Task 12 did not touch them: the baseline browser runs were taken while parallel vitest runs loaded
the machine, this window had none of those. The tile-pipeline, spatial-index and first-tiles
stages are slower than the baseline's medians (they are code Task 12 did not change), and both
are within this window's run-to-run spread; their share of time to map has grown because the generator stages shrank. All 11
values are now `DEFAULT_STAGE_WEIGHTS_MS` in `packages/app/src/lib/loading-progress.ts`.

### Restore with replay (9 edits: 5 climate, 4 rotations; 3 reloads, ms)

| Metric | Run 1 | Run 2 | Run 3 | **Median** | Baseline (1 run) |
|---|---:|---:|---:|---:|---:|
| routes-economies end | 3288 | 4434 | 6929 | | 20085 |
| `fm:generated` | 4438 | 6655 | 8662 | **6655** | 25175 |
| `fm:first-tiles` | 5068 | 7629 | 9709 | **7629** | 25656 |
| replay cost (`generated` − routes end) | 1150 | 2221 | 1733 | **1733** | 5090 |
| `first-tiles` − routes end | 1780 | 3195 | 2780 | **2780** | 5571 |

Run 3 shows `routes-economies` ending at 6.9 s, the machine was busy. Every restore ran exactly
1 `tile-pipeline` build (checked on run 3 with 9 replayed edit stage entries). Run 1 (quiet):
the 9 edits cost 5 × climate (142, 112, 96, 93, 92) + 4 × remap (48, 29, 28, 27) ms, then one
tile-pipeline (373) and one spatial-index (105) build. The restored session showed the edited
climate (`subtropical-south`) in the panel.

### Slow 4G, cold context (3 runs, fresh isolated context each)

| Metric (ms) | Run 1 | Run 2 | Run 3 | **Median** | Task 11 "after" |
|---|---:|---:|---:|---:|---:|
| `fm:boot` (main chunk ran) | 1553 | 1540 | 1547 | **1547** | 1582 (no preload) |
| `fm:worker-ready` | 2744 | 2697 | 2706 | **2706** | 2963 (no preload) |
| first-contentful-paint | 1692 | 1644 | 1644 | **1644** | 1872 |
| icon font (4.6 kB subset) loaded | n/a | 2249 | 2264 | **≈2256** | 2484 |
| `fm:first-tiles` | 7602 | 6785 | 8750 | **7602** | n/a |

The icon font is the 4.6 kB subset (baseline 333 kB, loaded at 2.42–4.82 s depending on the
measurement). Slow 4G time to map (7.6 s median) is within noise of desktop (7.5 s): generation is the
bottleneck, and runs ranged 6.8–8.8 s on Slow 4G. The network only delays the start (worker running at 2.7 s vs 75 ms).

### Summary: before → after

| Path | Before (baseline) | After (Task 13) |
|---|---:|---:|
| **Time to map, cold desktop (`fm:first-tiles`, median of 5)** | **23.95 s** | **7.53 s** (−69%) |
| `fm:generated` | 23.13 s | 6.21 s |
| routes-economies | 19.87 s | 4.48 s |
| generation start (`fm:generate-posted`) | 582 ms | 46 ms |
| first-contentful-paint | 672 ms | 120 ms |
| restore, 9 edits (`fm:first-tiles`) | 25.66 s (replay 5.09 s) | 7.63 s (replay 1.73 s) |
| Slow 4G: worker running / icon font loaded | 2963 ms (Task 11 baseline) / 4.8 s | 2706 ms / ≈2.26 s |
| main chunk (gzip) | 77.2 kB | 59.8 kB |

The Task 12 estimate was 11–13 s time to map; the measured 7.5 s is better, partly because the
machine was less loaded than during the baseline. Compared with the quietest run alone (run 1:
5.64 s), the gain is 4.2×. routes-economies is still the largest stage (59% of time to map) but
no longer dominant; tile-pipeline + spatial-index + first-tiles (≈2.2 s, 29%) are now the next
cost if more work is wanted.

### Visual check (Chrome, desktop)

Screenshots were taken in the (since deleted, git-ignored) SDD workspace:
`task-13-fresh-overlay.png` (full "Forging your world" overlay, 56%, atlas panel dimmed behind),
`task-13-fresh-map.png` (map, panel and telemetry after load, overlay gone),
`task-13-climate-compact-overlay.png` (compact "Redrawing the map" overlay after changing the
latitude band; the panel stays usable),
`task-13-reload-restoring.png` and `task-13-reload-restored.png` (reload with the atlas collapsed
and the tropical climate: the panel is collapsed in every animation frame sampled during load,
and the restored map and tropical-desert telemetry match the edited state).

## After merging main (Wave 0 + Wave 1, 2026-11-17)

Main landed Wave 0/1 (cultures, namebases, auto settlement count, Urquhart road hierarchy,
interior highways) with its own route speedups. It changed generator output and both
`routes.ts` and `rail.ts` conflicted with this branch.

### Resolution

- Main independently added bucket grids for rail and road crossing checks and for built rail
  curves (64×64 / 128×128 over the map bounds, bbox bucketing then the exact cross test),
  per-edge memoized `findSafeOceanCrossing`, and shared A* scratch. These cover hotspots #1–#2
  of Task 12, so main's versions were taken and this branch's `segment-grid.ts`, its tests and
  the per-half-edge safe-ocean cache were removed.
- Kept from Task 12: the built-rail half-edge flags (`PlanarRailGraphState.builtHalfEdge`), which
  replace `edges.has(edgeKey(…))` string lookups in rail A*. Main does not have an equivalent.
- Golden hashes were re-recorded on main's unmodified generator (main's `index.ts` and `rail.ts`
  swapped in, recorded, re-run stable), then the merged code was checked against them: all six
  cases identical. Per the spec, the baseline is "the pre-change code", which is now main.
- `world.settings` v2 (`settlementCount: number | 'auto'`, default `'auto'`, v1 migrates to
  `'auto'`) and `world.recipe` v2 (v1 recipes dropped; output changed) — see the persistence README.

### Measurements (node bench, 5 runs, medians, ms)

| routes-economies | total generateWorld |
|---|---|
| main's `rail.ts`: 4148 | 4682 |
| merged (built-half-edge flags): **3500** | **4152** |

Browser, cold desktop, 5 reloads: time to map median **6.98 s** (5.27–7.41), routes-economies
**4356 ms** (3132–4670). Pre-merge: 7.53 s / 4478 ms. Stage weights in `loading-progress.ts`
are within ≈3% and were left as is.

### Profile after the merge (node, 6 worlds)

`segmentStaysOcean` is now the largest cost (≈27% of self time, via `findNearestCell`): half
from `findSafeOceanCrossing` (already memoized per edge) and half from the sea-lane Chaikin
passes in `buildSafeSeaCoordinates`. A hint-keyed memo of the sampled walk was tried and
dropped: 10% hit rate (5.4k hits / 46.5k misses on continents-2026). A memo keyed on endpoints
only is not exact, because `findNearestCell`'s 1e-14 tie tolerance can make the answer depend
on the hint cell. Further gains here need a cheaper exact ocean-segment test, not caching.

