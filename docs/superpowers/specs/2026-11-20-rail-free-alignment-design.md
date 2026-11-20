# Rail free alignment on the real ground — design

Status: draft for owner approval (2026-11-20). Branch `feat/wave-2a-economy-roads`.

## Intent and why

The rail planner today searches from cell centre to neighbouring cell centre, prices each step by the
difference of the two centres' elevations, and draws each line as a smoothed curve through those
centres. Cells on a 3,200 km map are 12–19 km across (median 15 km), so this forces lines through
arbitrary points and measures the ground wrongly. The owner's world (seed 2026, Continents, 3,200 km,
16:9) shows the results:

- **Huashan–Bixian** crests a 598 m cell centre. Straight from the 265 m cell to the 350 m cell, the
  ground the map draws tops out at 497 m, but those cells are not neighbours, so the search must pass
  the 598 m centre. Each step reads 1.75–2.0% centre to centre, so no tunnel is ever considered.
- **Out of Bixian** the line swings between about −84° and +24° on ground 14–36 m high: it follows the
  cell staircase (east, north, east), not the ground.
- **Aniquet–Tiao** goes over hills to 753 m with 3,071 m of climb and descent, when the search's own
  pick was a route to the east topping at 343 m with 1,053 m. The straightening pass (`pullTight`)
  swaps any stretch for a straight one whenever no step is over 3%, with no check of cost.
- **Chaoxian**: the Abilley line meets Chaoxian at about 88° to the Jing line, so a triangle curve
  4 km from the station takes the Monks train to Jing without calling at Chaoxian (8,571 people).

Owner rulings (2026-11-20):

- Lines must **never be required** to pass through a cell's centre. A cell is an area of the map, not a
  waypoint. ("That feels like an unnecessarily arbitrary requirement that's likely led to a bunch of
  other weird things in the train lines.")
- Slopes are the **real** slopes, on the ground the contours are drawn from, not centre-to-centre
  estimates.
- Straightening happens only where it is no dearer on that ground.
- Chaoxian is a through junction: the Monks train runs through and calls.
- Approach B (below) chosen.

## Goals

1. **Free alignment.** No line is required to visit any cell centre. A line's track is a path over the
   ground inside the band of cells around its rough route.
2. **One ground.** Every grade, climb, descent and tunnel length the rail planner uses is measured on
   the ground surface the map draws: `groundElevationAt` (`packages/generator/src/terrain-ground.ts`),
   which is `smoothGroundElevation` over `computeGroundField` — the same field the terrain tiles, relief
   and contours use (`packages/tiles/src/terrain-tile.ts`). Cell centre elevations are not used for rail
   grade or climb anywhere.
3. **Route choice priced on the ground.** The rough route (stage 1, on cells) prices each step by the
   ground along it: the sum of rises and falls along samples, the steepest sustained grade along it,
   and the tunnel the step would need where the ground rises above what a line can climb to.
4. **Laying priced on the ground.** The line itself (stage 2) is laid by a fine search over the ground
   inside the band, under the same rules (ruling gradient on the ground, turn limits, tunnels and their
   caps and costs, the climb charge). This replaces `pullTight`: a straight piece is taken only where it
   is no dearer on the ground, because the fine search only takes what is cheapest.
5. **Cells derived from the line.** A stretch's `cellPath` becomes the cells its drawn track passes
   through, in order. Every rule that reads cells (spacing between lines, crossings, station tracks,
   triangles, services, call distance) keeps working on that.
6. **Through junctions.** A line joining another at a station is laid so that its trains can run on
   through that station along the track they continue on, as a real junction is laid (see the real
   turning limits under "Settled after the builder check"), and they call there. A train is never taken past a station on
   a triangle curve when the station is where the lines meet. Chaoxian is the case in hand: the Monks
   train becomes Monks–…–Abilley–Chaoxian–Jing, calling at every station.

## Non-goals

- Freight trains as a separate kind of service. Every service stays a passenger service; line kinds
  (main, bulk, link) stay reasons the planner built track.
- Changing the economics: the ruling gradient (3%), the 30 m earthworks allowance, the climb charge
  (75 m of level line per metre up or down), tunnel caps by maturity (1 / 5 / 15 km; doubled for a
  tunnelling people, 5% tolerance), tunnel costs and ground factors, and line scoring stay as they are.
- Roads, rivers and sea routes.
- Service rules beyond what the new track changes.

## Anti-goals (failure even if it "works")

- Lines that wind more than today. The rule that searches again inside an ellipse any stretch longer
  than 1.33× its straight distance stays.
- Rail planning taking more than about 3× its present time on the owner's world (the routes and
  economies step is about 10.6 s in the browser today).
- A new failure in the rail tests (baseline at `babf082`: 47 failures, list in the session scratch
  `fails-spur5.txt`), or a change in which owner standards hold, without each change examined and
  judged net good.
- Any place name in code. No `process.env` in generator source. Output must stay deterministic for a
  seed (no unseeded randomness; ties broken by id; the `det*` maths helpers where the code uses them).

## Constraints

- `Route` keeps its shape (`packages/core/src/ontology.ts`). `cellPath`'s comment changes to "the cells
  the track passes through, in order". `coordinates`, `tunnelSpans` (index ranges into the points) and
  `sharedSpans` keep their meaning.
- The generator runs in the browser worker as well as in node.
- Earlier owner standards stay binding. Among them:
  - the drawn line holds the ruling gradient on the ground over 2–30 km, with earthworks;
  - a line calls at a town of 5,000 it passes within 30 km, or keeps clear;
  - no running beside other track away from stations;
  - lines do not cross except at stations;
  - a station's tracks leave along its axis;
  - no spur that leaves its line at more than a right angle, and trains reverse only at the end of a
    line;
  - the cap on how much rail a landmass gets.

## Approaches

- **A. A fine grid everywhere.** Replace the cell search with a ground-priced grid of points about
  3–4 km apart. A line is a free path across it. Most faithful, but it rewrites most of the 5,700-line
  planner and searches about 16× as many points: planning could reach a minute or more.
- **B. Two stages (chosen).** Stage 1 picks the rough route on cells, each step priced on the ground it
  crosses. Stage 2 lays the actual line with a fine ground-priced search inside a band about two cells
  (about 30 km) either side of the rough route. Cells become a result of the line, so the existing rules
  keep working. Costs: a better route more than about 30 km off the rough one can be missed, and planning
  takes roughly 2–3× as long.
- **C. Bend only the drawing.** Keep the planner and route the drawn line off the centres. Rejected: the
  choice of route would still be made centre to centre, so Huashan would still cross the 598 m crest.

## What is decided

- **Stage 1 (cells).** Step costs and the steep / tunnel tests for each half-edge come from ground
  samples along the step, about every kilometre:
  - **climb** is the sum of rises and falls between samples;
  - **grade** is the steepest sustained grade over the step: rise less 2 × 30 m earthworks, over runs of
    2 km or more;
  - **tunnel metres** are the length where the ground stands above the height the approaches can reach
    at the tunnel grade.

  This replaces the centre-difference `rawSlope` / `steep` / `tunnelMetersOfStep` inputs in
  `precomputeHalfEdgeMetrics` and `plainStepCost`. The rough route still runs centre to centre; only its
  prices change.
- **Band.** Stage 2 searches inside every cell within 2 rings of the stage 1 cells, plus whatever the
  call and station rules already add.
- **Stage 2 (fine).** A ground-priced search over points much closer together than cells, inside the
  band:
  - from the start station's track direction to the end station, under the leg rules that apply today
    (turn limits on the ground, the ruling gradient on the ground, tunnels within the cap, no crossing,
    no running beside other track away from stations, calls);
  - its result, smoothed, is the drawn line;
  - `cellPath` is derived from the drawn line.
- **Retired.** `pullTight` and the centre-based drawing (`buildSmoothChainMercator` /
  `dryLandChaikinSmooth` as fed by cell centres). The grade replan loop (`stepsTooSteepAsDrawn` with
  barring) has nothing to do once stage 2 holds the grade on the ground. It stays only if a check of the
  drawn line still finds a breach.
- **Junction rule (goal 6).** Lives in the planner, not the services builder:
  - **arriving:** a line joining a station with track already there arrives as a real junction does:
    alongside the track its trains continue on, facing on along it (see the real turning limits under
    "Settled after the builder check");
  - **continuing:** that track is the one towards the line's own traffic beyond the station (for the
    Abilley line, towards Jing);
  - **no way in:** where no such arrival exists, the line ends at the station as a terminus;
  - **triangle curves:** a triangle curve is not built where it would take a line's trains past the
    junction station of that same line.

## Settled after the builder check

Marked *(call)* where it is the designer's call rather than the owner's ruling. The owner can overrule
any of these.

- **Chaoxian runs through.** The Monks train runs through to Jing; it does not end at Chaoxian. The
  owner said changing trains one stop short "doesn't feel right" and agreed the train should be
  Monks–…–Abilley–Chaoxian–Jing.
  - Lines always share track (standing owner rule). Both the Quang and the Monks trains run on over
    Chaoxian–Jing. Any part of the services builder that stops a second line running on along a track
    another line already uses is a bug to fix, not a rule. That includes pairing only the straightest
    two tracks at a station, and the under-4-stations limit on running on.
- *(call)* **The continuing track** at a junction is the one carrying most of the joining line's rail
  tonnes beyond the station, measured on the economy pairs the line serves. On a tie or no tonnes, it
  is the track towards the line's next planned stop.
- *(call)* **Where stage 2 runs.** It runs as each line is accepted, leg by leg inside `routeLine`, so
  later lines see real track; it does not run once at the end.
- *(call)* **When stage 2 fails.** If it finds no line inside the band:
  1. Widen the band to 3 rings once.
  2. If that still fails, bar the stage 1 step nearest the failure and plan stage 1 again, as the grade
     loop does today.
  3. Only then drop the call or the line, by today's rules.

  There is never a fallback to cell centres.
- *(call)* **A town stage 2 passes** within calling distance becomes a call, and the line is planned
  again, by `routeLine`'s existing mechanism. Towns already cleared for this line stay no-go, as now.
- **Real turning limits** (owner, 2026-11-20: "use real turning limits, not your cell-scale thing", and
  research how much lines really deviate at stations). Source: `reports/Rail curvature and station
  alignment.md`. Marked *(sourced)* or *(estimate)* as that report labels them. These replace every
  per-step angle limit (`maxRunningDeflectionDeg` 96°, `maxStationDeflectionDeg` 60°,
  `maxStationStartDeflectionDeg` 96°) and the per-step curve cost.
  - **Minimum radius, a hard limit on the drawn line** *(sourced)*:

    | Class | Minimum radius |
    |---|---|
    | Main lines | 300 m |
    | Mountain main lines on their climbs | 190 m |
    | Branches | 120 m |

    The Gotthard and Arlberg are 300 m, the Semmering 190 m, and US trunk lines 175–220 m; branches ran
    110–125 m.
  - **Typical curves, which the cost steers towards:**
    - real lines used their minimum rarely, and the average curve was about 30° on a 500–800 m radius
      *(sourced)*;
    - rougher country had more bends, not sharper ones, with straights of 0.35–1.7 km between them
      *(sourced)*;
    - the curve cost charges for total turning so a line's total curvature stays near real figures: about
      13°/km on plains, 20–35°/km on rolling ground, about 50°/km in hills and up to about 100–260°/km
      on mountain ramps *(sourced: Wellington, 1880 US census)*.
  - **Overall change of direction:**
    - the net change of heading over about 15 km stays within about 45–60° on lowland and about 90° on
      hilly ground *(estimate)*;
    - a turn of more than 90° within a few km is a horseshoe or loop, allowed only where it gains height
      on a mountain climb *(sourced as practice: Horseshoe Curve 220° in 724 m, Tehachapi 360° in
      1.15 km)*.
  - **Through stations:**
    - platforms are laid straight, or on curves no tighter than 500–1,000 m *(sourced: modern rules; the
      1878 Board of Trade treated curved platforms as a hazard)*;
    - a line passing a through station turns 0–10° across it, and up to 20–30° only at a constrained
      big-city station *(estimate)*;
    - a line that would need more keeps straight; it either stays clear of the town or calls at a station
      set a few km off it, by the existing call and clearance rules *(sourced as practice: "Road"
      stations)*.
  - **Junctions** *(sourced, except the last point)*:
    - a branch leaves at about 5° (turnouts of 1 in 8 to 1 in 12) and runs alongside past the
      platforms;
    - it then curves away at its own radius, so the angle a map shows opens up beyond the station;
    - where two equal lines split, the station sits in the fork (a wedge station);
    - the direction a joining line faces as it leaves the station area, read about 1–3 km out, decides
      which way its trains can run on. More than 90° back from that direction needs a reversal or a
      triangle *(estimate)*.
  - **Services.** The services builder's through-running test (`THROUGH_RUNNING_MAX_TURN_DEG`) reads
    the direction each track faces beyond the station throat (about 1–3 km out), not the angle at the
    platform. *(call)* Its value is re-derived from the junction rule above.
- *(call)* **Climb test.** The reference is the least-cost line on the ground under the same rules
  inside the stretch's band, not the least-climb line. A stretch's cost on the ground is within 5% of
  that reference.
- *(call)* **Heights on the ground too.** Every height-based term moves to the ground: the elevation
  penalty tiers, the 2,800 m cutoff and the emergency divide test use the highest ground sampled along
  the step. Biome tests (alpine, ice) stay per cell.

## Left to the builder

- The form and spacing of the fine points (a lattice of about a quarter of a cell, about 3–4 km, is the
  expected order), and how headings are carried as search state.
- How the fine path is smoothed into the drawn line, as long as the drawing keeps the ground grade and
  turn limits the search held.
- How the planner's track state (`PlanarRailGraphState`: nodes, edges, rings, segments for crossing
  tests, station axes) is fed from fine geometry rather than centre-to-centre segments.
- Performance tactics: caching ground samples per half-edge, typed arrays, bounding stage 2 by the band.
- Order of work, as long as each step leaves the branch testable.

## How it is checked

- **Owner's world:**
  - Huashan–Bixian no longer crests the 598 m centre. Its highest ground is at most that of the
    shoulder (about 500 m) or it takes another way.
  - Out of Bixian, no heading swings on flat ground.
  - Aniquet–Tiao's highest ground is about 350 m or less.
  - The Monks train calls at Chaoxian.
- **Every seed** used so far:
  - owner continents 3,200 km;
  - continents 2026;
  - mediterranean 424242 A4 portrait;
  - pangea 1;
  - rescale 2026 6,000 km;
  - shattered 215935;
  - archipelago 7.

  Stations served, track, services and grade are compared before and after, and every change is examined
  and judged.
- **World-wide standards as tests,** holding on every test world:
  - no stretch's drawn line is held to cell centres. On ground flatter than the foothill grade (0.6%),
    the drawn heading does not swing back and forth within a cell's width;
  - no stretch climbs more than needed: its total climb and descent on the ground is within a stated
    margin of the least-climb path inside its own band under the same rules;
  - no train passes a junction station of its own line on a curve.
- Rail test failures: none new against the `babf082` baseline. Planning time on the owner's world
  measured before and after.
