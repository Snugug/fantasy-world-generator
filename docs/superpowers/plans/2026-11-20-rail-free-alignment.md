# Rail Free Alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rail lines go wherever the real ground makes sense, never forced through cell centres, priced
on the ground the map draws, turning like real railways, with through junctions where trains call.

**Architecture:** Two stages, plus the junction and turning rules.
- **Stage 1** keeps today's cell search, re-priced from ground samples along each step.
- **Stage 2** is a new fine search over a lattice inside a band of cells around each stage 1 path. It
  runs at the one place a path becomes track (`commit` in `planEngineeredRailRoutes`), and its
  smoothed polyline is the track.
- **Cells follow the track.** Each line's `cellPath` is derived as the cells that polyline crosses, so
  every cell-reading rule keeps working.
- **Real geometry for the rules.** Real turning limits replace the per-step angle limits. Junctions and
  services read real geometry.

**Tech Stack:** TypeScript, vitest, pnpm workspace (`packages/core`, `packages/generator`).

**Spec:** `docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md` (read it in full; its "Settled
after the builder check" section holds the turning limits and the junction rule).
Research behind the turning numbers: `reports/Rail curvature and station alignment.md` (untracked; do
not commit `reports/` or `research_notes/`).

## Global Constraints

**Code and data rules**
- No place names in code. No `process.env` in generator `src`. Output is deterministic for a seed:
  - no unseeded randomness;
  - ties broken by id or index;
  - use the `det*` maths helpers (`detCos`, `detAcos`, `detSin`) where `rail.ts` already does.
- `Route` keeps its shape. `cellPath` means "the cells the track passes through, in order".
  `coordinates`, `tunnelSpans` and `sharedSpans` keep their meaning (`packages/core/src/ontology.ts`).
- The ground is `groundElevationAt(state, lon, lat)` (`packages/generator/src/terrain-ground.ts`). The
  terrain tiles and contours use the same field. No rail grade, climb, tunnel or height term reads
  `cells.elevationMeters` once this plan is done. Biome tests (alpine, ice) stay per cell.

**Economics that stay unchanged**

| Setting | Value |
|---|---|
| Ruling gradient | 0.03 |
| Earthworks allowance | 30 m |
| Climb charge | 75 m of level line per metre up or down |
| Tunnel grade share | 0.8 |
| Tunnel caps (km, by maturity 0 / 0.5 / 1) | 1 / 5 / 15 |
| Tunneller cap factor | ×2 |
| Tunnel cap tolerance | 5% |
| Tunnel cost factors | as now |
| Elevation penalty tiers | 500 / 1,150 / 1,650 / 2,200 m |
| Height cutoff | 2,800 m |

**Stage 2 search**
- The band is the cells within 2 rings of the stage 1 path. On failure it widens once to 3 rings.
- After that it fails to the caller, which bars the stage 1 step nearest the failure and plans again.
- There is never a fallback to cell centres.

**Turning limits (spec, sourced unless marked)**
- **Minimum radius on the drawn line:** main lines 300 m, mountain climbs 190 m, branches 120 m.
- **Default curve:** about 600 m radius (within the typical 500–800 m), with straights between curves.
- **Total curvature budget:** about 13°/km plains, 20–35°/km rolling, about 50°/km hills, up to
  100–260°/km mountain ramps.
- **Net change of heading over about 15 km** *(estimate)*: at most about 60° lowland and 90° hilly.
  A turn of more than 90° within a few km happens only on a mountain climb, and only where it gains
  height.
- **Through station:** a line turns 0–10° across it, and up to 30° at a big-city station *(estimate)*.
  A big-city station is a capital, or a town with population ≥ `RULES.majorPopulation` (20,000).
- **Junction:** a branch leaves at about 5°, runs alongside past the platforms, and then curves away.
  Its direction is read 1–3 km out, and more than 90° back from the way its trains run needs a reversal
  or a triangle *(estimate)*.

**Junctions and services**
- Lines always share track (standing owner rule). The services builder never stops a second line
  running on over track another line uses.
- The continuing track at a junction is the one carrying most of the joining line's rail tonnes beyond
  the station, by the economy pairs the line serves. On a tie, or with no tonnes, it is the track
  towards the line's next planned stop.
- A triangle curve is never built where it would take a line's trains past that line's own junction
  station.

**Git and process**
- Per-task commits on `feat/wave-2a-economy-roads` are approved. No push, and no merge to main.
- Never use `git stash`. Leave the untracked `architectural-styles-preview.html`, `reports/` and
  `research_notes/` alone.
- Update root `TODO.md` and the ledger `.superpowers/sdd/2026-11-17-wave-2a-economy-and-road-hierarchy/progress.md`
  in every task's commit.

**Test baseline**
- At `babf082` there are 47 rail-test failures (list:
  `/tmp/claude-1000/-home-snugug-Development-fantasy-maps/8637cfef-ad96-4381-b2c3-7e811a2b49a5/scratchpad/fails-spur5.txt`).
- No new failure is allowed. Each changed failure is examined and recorded in the ledger as net good
  or bad.
- The golden-hash fixture (`packages/generator/test/fixtures/golden-world-hashes.json`) is regenerated
  only in Task 8, after the world-wide checks pass.

**Commands**
- Run tests from the repo root: `pnpm vitest run <files>`.
- Scratch scripts run with `node /home/snugug/Development/fantasy-maps/node_modules/.pnpm/vite-node@2.1.9/node_modules/vite-node/vite-node.mjs <script>`
  from `packages/generator`.
- Background runs use `run_in_background` or Monitor, never shell `&`.

## Review Focus

1. **A band that holds no legal line**, for example at a narrow isthmus, or where a station's only way
   out is across existing track. Stage 2 widens once and then fails the line cleanly. It must not throw,
   loop, or emit a line through cell centres. Test in Task 3 and Task 4.
2. **A station at the water's edge or at a map border, where the axis points to sea.** Stage 2 still
   leaves along the land side within the station turn limit, or the line is refused there. Test in
   Task 3.
3. **Tunnels in stage 2.** A lattice step over the ruling gradient is laid as a tunnel only within the
   cap for the line's polities, and `tunnelSpans` index the portals in the final `coordinates`. Test in
   Task 5.
4. **Determinism.** The same seed gives byte-identical routes, whatever the order of `Map` iteration,
   across two runs in one process. Test in Task 4.
5. **Pinned existing rail routes (`existingPinnedRailRoutes`).** They keep their stored geometry
   unchanged. They are not re-laid by stage 2. Test in Task 5.

---

### Task 1: Ground profile of a piece of line

**Files:**
- Create: `packages/generator/src/rail-ground.ts`
- Test: `packages/generator/test/rail-ground.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface GroundProfile {
    lengthMeters: number;
    /** Sum of |rise| between successive samples. */
    climbMeters: number;
    /** Steepest (|Δh| − 2·earthworksMeters) / run over windows of 2–30 km; 0 when shorter than 2 km. */
    sustainedGrade: number;
    highestMeters: number;
    /** Metres where the ground stands above what approaches from either end can reach at `tunnelGrade`. */
    tunnelMeters: number;
  }
  export function groundProfileOfPiece(
    state: WorldState, lon0: number, lat0: number, lon1: number, lat1: number,
    opts: { stepMeters?: number /* default 1000 */; earthworksMeters: number; tunnelGrade: number },
  ): GroundProfile;
  ```

- [ ] **Step 1: Write the failing tests.** Use a real small world from `test/helpers/rail-worlds.ts`
  (`railWorld('continents-2026')`). Every expected value comes from samples of `groundElevationAt`
  taken in the test along the same piece: these claims restate the spec's definitions, not the code.
  - `it('a piece's climb is the sum of the ground's rises and falls along it')`: compare with the test's
    own 1 km sampling, within 1 m.
  - `it('the highest point is the highest ground sampled along the piece')`.
  - `it('ground that never rises above the line the approaches can reach needs no tunnel')`: a piece on
    ground whose sampled grade stays under `tunnelGrade` gives `tunnelMeters === 0`.
  - `it('a hump between two level ends is tunnelled only where the ground stands above the approaches')`:
    pick a piece across a hill and check that `tunnelMeters` is shorter than the stretch of ground above
    the higher end.
  - `it('a piece shorter than 2 km has no sustained grade')`.
- [ ] **Step 2: Run the tests.** Run `pnpm vitest run packages/generator/test/rail-ground.test.ts`.
  Expected: FAIL, module not found.
- [ ] **Step 3: Implement `groundProfileOfPiece`.**
  - Sample at ⌈length/step⌉+1 evenly spaced points by linear lon/lat interpolation, clamping ground
    to ≥ 0.
  - Find the tunnel stretch by climbing at `tunnelGrade` from each end. The ground above the lower of
    the two reachable heights is underground.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(rail): ground profile of a piece of line, on the ground the map draws`

### Task 2: Stage 1 priced on the ground

**Files:**
- Modify: `packages/generator/src/rail.ts`:
  - `precomputeHalfEdgeMetrics` (about lines 605–686);
  - `computeStepCost` (about 1190–1259);
  - `plainStepCost` (about 3524–3537);
  - the tunnel rules setup in `planEngineeredRailRoutes` (about 2491–2535), so tunnel metres come from
    the profile.
- Test: `packages/generator/test/rail-engineering.test.ts` (add).

**Interfaces:**
- Consumes: `groundProfileOfPiece` (Task 1).
- Produces: `HalfEdgeMetrics` gains `climbMeters: Float32Array`, `highestMeters: Float32Array` and
  `tunnelMeters: Float32Array`. These are per half-edge, profiled on the straight piece between the two
  cell centres. The changes to existing fields:
  - `rawSlope` becomes the profile's `sustainedGrade`;
  - `steep` is set when `sustainedGrade > rulingGradient`;
  - the elevation tier input `rawElev` becomes `highestMeters`.

- [ ] **Step 1: Write the failing tests** (owner world `owner-continents-2026-3200km`).
  - `it('a step's climb charge is the ground's rise and fall along it, not the difference of its ends')`:
    for every rail half-edge on the owner world's routes, compare the planner's exposed climb metres
    with `groundProfileOfPiece`. Expose the metrics through an existing report seam or a test-only
    export named `halfEdgeMetricsFor(state)`.
  - `it('a step is steep where its ground grade, not its centres, is over the ruling gradient')`.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Profile each dry half-edge once, sharing the result with its twin.
  - In `computeStepCost` and `plainStepCost`, the climb is `climbMeters` (or `tunnelGrade × distance`
    on a tunnelled step), and the under-ground metres are `tunnelMeters`.
  - `tunnelMetersOfCells` keeps its signature and uses the profile.
- [ ] **Step 4: Run the tests,** plus all `packages/generator/test/rail-*.test.ts`. Compare the failure
  list with the baseline and record every changed line in the ledger.
- [ ] **Step 5: Time it.** Measure rail planning on the owner world before and after with
  `scratchpad/time7.ts`, and record the result in the ledger.
- [ ] **Step 6: Commit.** `fix(rail): price every step on the ground it crosses, not the difference of cell centres`

### Task 3: Stage 2, the fine alignment search

**Files:**
- Create: `packages/generator/src/rail-alignment.ts`
- Test: `packages/generator/test/rail-alignment.test.ts`

**Interfaces:**
- Consumes: `groundProfileOfPiece` (Task 1). Tunnel rule inputs as in `rail.ts`.
- Produces:
  ```ts
  export type LineClass = 'main' | 'branch';
  export interface AlignmentEnd { lon: number; lat: number; /** unit mercator heading the track must leave/arrive along, or null */ heading: [number, number] | null; /** max deviation from heading, deg */ toleranceDeg: number }
  export interface AlignmentQuery {
    state: WorldState;
    band: Uint8Array;                       // 1 = cell may hold the line
    from: AlignmentEnd; to: AlignmentEnd;
    lineClass: LineClass;
    cellAllowed: (cell: number) => boolean; // other track's rings, towns kept clear, own earlier legs
    crossesTrack: (ax: number, ay: number, bx: number, by: number) => boolean; // mercator
    tunnel: { grade: number; capMetersAt: (cell: number) => number; costPerMeterAt: (cell: number) => number } | null;
  }
  export interface Alignment {
    points: Array<[number, number]>;        // mercator, smoothed, first/last = station points
    tunnelSpans: Array<[number, number]>;   // inclusive point-index ranges
    cells: number[];                        // cells the drawn line passes through, in order, consecutive neighbours
    costMeters: number;                     // in metres of level line, same units as stage 1
  }
  export function layAlignment(q: AlignmentQuery): Alignment | null;
  export const ALIGNMENT_RULES: { latticeMeters: number; minRadiusMeters: Record<LineClass | 'mountain', number>; defaultRadiusMeters: number; curvatureCostPerDeg: number; maxTurnPerLatticeStepDeg: number };
  ```
  The values are 300 / 190 / 120 m minimum radius and a 600 m default (from Global Constraints).
  `latticeMeters` is about a quarter of the median cell spacing; the implementer derives it from the
  mesh.

- [ ] **Step 1: Write the failing tests.** Oracles are the spec and Global Constraints, not output.
  - `it('a line need not pass through any cell centre')`: on the owner world, lay Huashan's cell to
    Bixian's cell in the band around today's stage 1 cells. No polyline vertex other than the end
    stations lies within 1 km of a cell centre the line passes. The highest ground along the line is at
    most 510 m (shoulder 497 m, in the spec).
  - `it('a line on flat ground does not swing')`: on the owner world, the first 20 km out of Bixian (ground
    under 40 m) has net heading change at most 10° over any 5 km.
  - `it('no drawn curve is tighter than its class minimum radius')`: check every three consecutive points
    for main = 300 m.
  - `it('the line holds the ruling gradient on the ground outside its tunnels')`: use
    `drawnGradesOnGround` from `test/helpers/rail-geometry.ts`, with no breach.
  - `it('a line leaves and arrives within its stations' heading tolerance')`.
  - `it('a band with no legal line gives null, not a line through centres')`: a band of two disjoint
    cells.
  - `it('a station whose heading points to sea leaves on the land side within tolerance, or the leg is null')`
    (Review Focus 2).
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement `layAlignment`.**
  - **Search:** A* over (lattice node, heading bucket of 16), restricted to band cells for which
    `cellAllowed` is true.
  - **Step cost:** distance × the stage 1 grade penalty on the step's `sustainedGrade`, plus 75 ×
    `climbMeters`, plus tunnel metres × cost, plus `curvatureCostPerDeg` × turn.
  - **Hard limits:** turn per lattice step ≤ `maxTurnPerLatticeStepDeg`; a step over the ruling gradient
    only as a tunnel within the cap; no crossing.
  - **Smoothing:** fillet each vertex with the default radius, dropping to the class minimum where the
    straights are short. A vertex that cannot take the minimum is refused in the search (look-ahead on
    turn per step).
  - **Cells:** derive `cells` by walking the drawn polyline and recording each cell entered (with
    `findNearestCell` and a moving hint), keeping consecutive neighbours.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(rail): lay each line freely over the ground inside a band, never through cell centres`

### Task 4: Stage 2 becomes the track

**Files:**
- Modify: `packages/generator/src/rail.ts`:
  - `commit` (about 2897), `layPlanned` (about 3604) and `lay` (about 4001);
  - `PlanarRailGraphState`: `addPath` and `wouldCrossExisting` (about 765–900), plus a new
    `addPolyline`;
  - remove `pullTight` and its call (about 4594–4652, 5241).
- Test: `packages/generator/test/rail-network.test.ts` (add).

**Interfaces:**
- Consumes: `layAlignment`, `Alignment` (Task 3).
- Produces, inside `planEngineeredRailRoutes`:
  - `const alignmentOf = new Map<string, Alignment>()`, keyed by `chainKey(cells)`. This is the derived
    cells between two consecutive station cells, joined with `,` in the direction of increasing first
    cell id.
  - `commit(path)` now:
    1. runs stage 2 for each station-to-station piece of `path`;
    2. replaces each piece with the alignment's `cells`;
    3. stores the alignment;
    4. calls `railGraph.addPath(derivedCells)` and `railGraph.addPolyline(points)`;
    5. returns `boolean` (false when stage 2 failed at 3 rings).

    Callers treat false as a failed line. The outer loop in `generateEngineeredRailRoutes` bars the
    stage 1 half-edge nearest the failure, using the existing `barred` / `SpurStep`-style channel; add
    `alignmentFailures: number[]` to the plan output.
  - `wouldCrossExisting` tests against the stored fine segments.

- [ ] **Step 1: Write the failing tests.**
  - `it('every rail route's cells are the cells its drawn line passes through')`: on all
    `RAIL_WORLDS`, walk `coordinates`, derive the cells, and compare with `cellPath` (ignoring
    `sharedSpans` chords).
  - `it('no two lines cross away from a station')`: test on drawn coordinates for all rail worlds (if an
    existing test covers this on drawn lines, extend it instead).
  - `it('the same seed lays byte-identical rail twice in one process')` (Review Focus 4).
  - `it('a line stage 2 cannot lay is planned again without the step it failed on, never laid through centres')`:
    on a world where `alignmentFailures` is non-empty, no route vertex sits within 1 km of a centre
    through which it bends more than 20°.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement as above.**
  - Every check that ran on a stage 1 path before `commit` now runs on the derived cells after stage 2,
    before acceptance:
    - `rulesHold`, `densityOk`, `keepsNeighboursNear`, `passedWithoutCall`, `sideBySideOk`,
      `throughRunningOk`.
  - A town the derived cells pass within calling distance, and that the line does not call at, fails the
    piece. The outer `routeLine` loop then adds the call (its existing passed-place mechanism).
- [ ] **Step 4: Run the tests,** plus all rail tests, against the baseline. Record changes in the ledger.
- [ ] **Step 5: Commit.** `feat(rail): the freely laid line is the track; cells follow it; straightening pass retired`

### Task 5: Draw what was laid

**Files:**
- Modify: `packages/generator/src/rail.ts`:
  - `emitStationToStationRoutes` (about 5477–5692), so it takes the `alignmentOf` map;
  - `withTunnelSpans` (about 5394), so it uses the alignment's spans;
  - remove the centre-fed `buildSmoothChainMercator`, `dryLandChaikinSmooth` and `drawnTooSteep` use for
    laid chains.
- Modify: `packages/generator/src/rail-triangles.ts`, only where it reads `cellPath` as centre geometry.
- Test: `packages/generator/test/rail-shapes.test.ts` (add).

**Interfaces:**
- Consumes: `alignmentOf` (Task 4).
- Produces: each emitted `Route` has:
  - `coordinates` from the alignment points, as lon/lat Float32, oriented from→to;
  - `tunnelSpans` from the alignment;
  - `cellPath` from the alignment cells.

  Pinned existing routes are passed through untouched.

- [ ] **Step 1: Write the failing tests.**
  - `it('a tunnel span's portals are points of the drawn line and the ground between them stands above the track')`
    (Review Focus 3).
  - `it('a pinned rail route keeps its coordinates exactly')` (Review Focus 5).
  - `it('no rail route vertex is forced onto a cell centre')`: across all rail worlds, the share of interior
    vertices within 500 m of a cell centre is under 5%. That is about the share expected by chance at
    this lattice; state the computed expectation in the test comment.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and all rail tests.** Then run `scratchpad/snapall.sh fa5` for the 7 worlds,
  and compare stations served, track pairs, services and grade breaches with `spur5-*`.
- [ ] **Step 5: Commit.** `feat(rail): draw each line as laid over the ground`

### Task 6: Real turning at stations and junctions

**Files:**
- Modify: `packages/generator/src/rail.ts`:
  - `RAILWAY_ENGINEERING_RULES`: remove `maxRunningDeflectionDeg`, `maxStationDeflectionDeg`,
    `maxStationStartDeflectionDeg` and `stationCurveReferenceDeg`, and add the spec's values;
  - `admitNewTrack`, `admit` and `settleAxis`;
  - the station tolerance passed to stage 2;
  - the junction rule.
- Modify: `packages/generator/src/rail-triangles.ts`, so no curve passes its own line's junction station.
- Test: `packages/generator/test/rail-through-running.test.ts` (add).

**Interfaces:**
- Produces: `STATION_TURN_RULES = { throughDeg: 10, bigCityThroughDeg: 30, branchLeaveDeg: 5, facingReadKm: [1, 3], maxBackFromRunningDeg: 90 }`
  in `rail.ts`. The continuing track comes from
  `continuingTrackAt(station: number, line: number[]): number /* neighbour cell */`, by the tonnes rule
  in Global Constraints.

- [ ] **Step 1: Write the failing tests** (all rail worlds).
  - `it('a line passing a through station turns no more than 10° across it, 30° at a big-city station')`:
    measure heading 1 km either side on the drawn line.
  - `it('a joining line faces on along its continuing track, never more than 90° back from it')`: measure
    heading 1–3 km out.
  - `it('no train is taken past its own line's junction station on a triangle curve')`: for every service,
    each chord stretch it rides passes no station of that service's line within calling distance.
  - `it('the Monks train calls at Chaoxian on its way to Jing')`: owner world; the names are test data,
    never code.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests, all rail tests and the 7-world snapshot.** Record changes.
- [ ] **Step 5: Commit.** `fix(rail): stations and junctions turn as real ones do; trains run through junction stations and call`

### Task 7: Services read real track and share it

**Files:**
- Modify: `packages/generator/src/rail-services.ts`:
  - `leavingDirection` uses, `turnDeg`, `trackDeg`, `runsOn` and `THROUGH_RUNNING_MAX_TURN_DEG`, so the
    through-running test reads the direction 1–3 km out;
  - the straightest-pair-only pairing and the under-4-stations run-on limit (rule 6), so a second line
    may run on over a track another line uses.
- Test: `packages/generator/test/rail-services.test.ts` (add).

- [ ] **Step 1: Write the failing tests.**
  - `it('two lines converging on one onward track both run on along it')`: all rail worlds; at every
    station where two tracks both run on into a third, a service runs over each of the two into it.
  - `it('a train reverses only at the end of its line')`: an existing standard; keep it green.
- [ ] **Step 2: Run the tests.** Expected: FAIL on the first.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests, all rail tests and the snapshot.** Record changes.
- [ ] **Step 5: Commit.** `fix(rail): services read the direction track faces and share track freely`

### Task 8: World-wide standards, owner checks, golden fixture

**Files:**
- Test: `packages/generator/test/rail-shapes.test.ts` and `packages/generator/test/rail-engineering.test.ts` (add).
- Modify: `packages/generator/test/fixtures/golden-world-hashes.json` (regenerated), `TODO.md`, ledger.

- [ ] **Step 1: Write the world-wide tests** (all rail worlds).
  - `it('total curvature stays within real lines' range for the ground it crosses')`: main lines on
    ground flatter than 0.6% average at most about 35°/km, measured per stretch over 10 km or more.
  - `it('the net change of heading over 15 km stays within 60° on lowland and 90° on hilly ground')`.
    Label it *estimate* in the test comment, citing the report.
  - `it('more than 90° within 5 km occurs only on a climb')`.
  - `it('each stretch costs within 5% of the cheapest line on the ground inside its band')`: re-run
    `layAlignment` without the network constraints, as a reference.
- [ ] **Step 2: Run them.** Fix the code, never the tests, until they pass. Record any real conflict in
  the ledger as a ruling.
- [ ] **Step 3: Run the owner-world checks** from the spec "How it is checked", using a scratch script:
  - Huashan–Bixian's highest ground ≤ 510 m;
  - no heading swing out of Bixian;
  - Aniquet–Tiao's highest ground ≤ about 350 m;
  - the Monks train calls at Chaoxian.
- [ ] **Step 4: Run the full suite** `pnpm vitest run` and compare with the baseline. Regenerate the
  golden fixture only after that, per the golden test's own update path.
- [ ] **Step 5: Time it.** Measure rail planning on the owner world and compare with the about 3× budget.
- [ ] **Step 6: Verify in the browser.** Check the owner world on dev server `butl662cy` (:5173). It must be
  the live code: check the served module, or restart the server if the watcher lost the file.
- [ ] **Step 7: Commit.** `test(rail): world-wide standards for freely laid lines`. Update TODO.md and
  the ledger.
