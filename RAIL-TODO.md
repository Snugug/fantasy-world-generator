# Rail TODO: free alignment on the real ground

Branch `feat/wave-2a-economy-roads`. Nothing is pushed or merged.

- **Spec:** `docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md`
- **Plan (superseded from Task 4 on):** `docs/superpowers/plans/2026-11-20-rail-free-alignment.md`

## What the owner asked for

- Lines are never required to pass through cell centres.
- Every slope, climb, tunnel and height is measured on the real ground (`groundElevationAt`, the same field as the contours).
- Lines are straightened only where it is no dearer.
- Chaoxian is a through junction: the Monks train calls there on its way to Jing.
- Lines share track freely.
- Fast: about the old ~6 s rail rebuild, never more than 3×.

## Restart (2026-11-21)

The Task 4+5 checkpoint (bc03758, the 2-ring lattice A*) was reverted (777b2de): it ran 22× slower and shrank the network. The work restarted from b9dda5d (Tasks 1–3).

Owner-approved change to the spec: the line is laid **inside the stage 1 cells** (a corridor), not a 2-ring band. Owner: "For now yes? It's not possible to tell until I see the results."

## How it works now

- **Stage 1 (cells, ground-priced).** A step from cell u to v is priced on the cheapest way across their shared edge: the straight piece between the centres, or u's centre → one of three points on the edge → v's centre. A hill on the centre line doesn't make a step steep when the line can pass beside it inside the same two cells. Profiles are filled lazily (`HalfEdgeMetrics.ensure`) and cached per world and per cell pair.
- **Laying (`rail-lay.ts`, `layStretch`).** Each stretch between stations is laid through exactly its stage 1 cells:
  - Seven candidate crossing points on every shared edge. A DP over the points (with the previous point as state, for turning) minimises rule breaches first, then cost.
  - Cost covers length × static multiplier × grade penalty, the climb charge, tunnels within the cap (back-to-back tunnels count as one), the 2,800 m cutoff and elevation tiers, bridges, and a turning cost.
  - Cells are convex, so the track stays in its cells. `cellPath` is exactly the cells the track passes through, and every cell rule still holds.
  - Stations: 2 km straight throats along the station axis. A line turning off the axis curves from the platform end.
  - Bends are rounded no tighter than 300 m and no broader than 6 km, kept inside the two cells, no higher than the corner they cut and within the ruling grade.
- **Retired:** `pullTight`, `buildSmoothChainMercator` and the centre-fed Chaikin chain, `withTunnelSpans` (tunnels now come from the laid chords).
- **Junctions:** a track that meets a station's axis side-on leaves by the end opposite the track its trains continue on. That track is the one carrying most tonnes between the two sides (spec call); otherwise the one it lines up with best.
- **Services (`rail-services.ts`):**
  - Through-running at a junction reads the way each track faces 3 km out, with a 90° limit (spec junction rule).
  - A line ending at a junction where its track runs on carries on over shared track to the next hub (6b).
  - A direct track counts as a way on even when a straighter line also uses the onward track, so trains run through their junction rather than round its triangle curve.

## Results (owner checks)

| Check | Result |
|---|---|
| Huashan–Bixian highest ground ≤ 510 m | Huashan has no rail: no candidate line reaches it on the economics (not refused by a rule) |
| No heading swing on flat ground out of Bixian | Yingzixiangz–Bixian runs straight on 13 m ground; checked in the browser |
| Aniquet–Tiao highest ground ≤ ~350 m | 287 m (was 731 m), climb 729 m (was 1,961 m) |
| The Monks train calls at Chaoxian | Tanascaid–…–Monks–…–Abilley–Chaoxian–Jing, sharing Chaoxian–Jing with the Wuwei–Xuzhou–Changzi line |

Network against babf082 (stretches / km / stations):

| World | Now | babf082 |
|---|---|---|
| owner | 106 / 12,642 / 99 | 109 / 12,433 / 100 |
| mediterranean | 114 / 18,490 / 112 | 113 / 17,726 / 112 |
| pangea | 112 / 11,663 / 108 | 121 / 12,001 / 115 |
| rescale | 91 / 15,022 / 93 | 93 / 15,239 / 94 |
| shattered | 41 / 4,851 / 44 | 42 / 4,898 / 44 |
| archipelago | 54 / 6,947 / 50 | 55 / 6,700 / 50 |

These counts come from the run before the junction and services changes. Rebuild time is about 1.5–2.5× babf082 on this machine (it was noisy): owner ~8–11 s vs ~5.5–8.6 s; pangea ~8.5–12 s vs ~4.5 s. b9dda5d took 25 s on pangea.

## Junctions in open country (2026-11-21, owner: "tracks only meeting at stations is strictly wrong")

- A leg may run out of its station on an existing track for up to 3 cells and branch off at a plain track cell, or join a track up to 3 cells before its goal. The branch turns off the track by no more than the station limit (60° at cell level). It may only use a track that its trains can run through the station onto, as new track must.
- The shared run is priced at 1/3 of new line: cheaper track, but every journey still runs the distance. At the existing 3.5% shared-track rate, branches made detours that broke the detour rule for later lines.
- Emission: stretches through a junction come from the line paths, station to station. The branch copies the trunk's laid points up to the junction point (marked `sharedSpans`), then is laid from there along the trunk's direction. The junction point is the first trunk point in the cell from which the branch heads forward.
- Services treat a route as a triangle chord only when it is shared at both ends.
- The landmass rail cap counts new track only.
- Owner world: Lyug–Ederva runs on the Hedelkovara line, then branches (as drawn by the owner); 5 junction branches; 103 stretches, 96 stations. Lost Bixian, Jingxianyuji, Utia, Walbeck; gained Brannoverbor, Elda, Pelenoron.

## Open

- [ ] Huashan: is a line there wanted even though the economics don't pick it?
- [ ] Pangea has 7 fewer stations than babf082. Examine them.
- [ ] Owner world lost Bixian, Jingxianyuji, Utia and Walbeck when junctions came in (detour-by-rail and ring refusals). Examine them.
- [ ] Short services remain on pangea (Jakanatchee–Tulkas–Anoste, Oromenorome–Arendil), rescale (Lassa–Elephani–Hawara, Ningzi–Nan–Ang) and archipelago (Tan–Sharbing–Quangdan, Tan–Sharbing–Hanjingtia).
- [ ] Yara–Olena still tops out at 621 m (it takes the saddle, but the saddle is as high).
- [ ] Tunnels: none are built on any test world now, because the laid line finds open ways. Check that a mountain world still tunnels where it must.
- [ ] The planner's own through-running checks (`THROUGH_RUNNING_MAX_TURN_DEG` in rail.ts) still use the old 60° platform-angle reading. Services now use the 3 km / 90° junction rule.
- [ ] `rail-alignment.ts` (Task 3 lattice search) and its tests are unused. Delete them?
- [x] Rail tests brought up to the new planning (7ec6b39): 34 failures of 304 (baseline babf082: 47); outdated tests removed (cart road, side-by-side stretches out of one station, tracks beside each other, `rail-alignment.ts`).
- [x] Station throats (51ab75d): the drawn throat keeps the end the planner chose, flipped only for a true hairpin (over 100° off both at the next cell and 30 km out). Okintelle: Pakanaskia runs on to Thal again (fixes the owner world's 220 km detours); Chaoxian: Abilley runs on to Jing.
- [x] Coast line (fcd9c4e, owner drawing 2026-11-22): a major place's line refused for stopping short runs on to the station it points at; one refused for passing a station too far round calls at it; an end already joined by track to the stop beside it is dropped (the line ends there). While running on, a town getting its first rail is held only to the far-round limit (3×). Owner world: Term–Suzdal–Puts–Kurosladogda–Ugano, Pinsk keeps its spur from Ugano; 99 → 102 stations; Mart stop-short gone. Other worlds: mediterranean 113 → 114, rest unchanged, no new detours. Not a bay bridge west of Suzdal: the line runs inland of the bay.
- [x] Chaoxian (e38e9ed): a side-on track enters by its own end rather than hook more than 100° round a station; triangle chords use the services' running-on test. Abilley's line ends at Chaoxian.
- [x] Dropped test "capital reaches another capital without reversing" (61b6655): owner ruled passengers change trains at a Y (Chenyanlun).
- [x] Rail tests: 26 of 297 fail at fcd9c4e (were 29 at e38e9ed).
- [x] Stations met along their axis (owner 2026-11-22, Pakanaskia–Okintelle drawing po-line.png: "a more sweeping motion"). Cause: a stretch's first cell may lie up to 60° off a station's axis (96° where a line starts off a station's track); the drawn line must leave along the axis, so it turns about twice that within a few km (Okintelle: first cell 53° off, a 99° hook, crossing the river twice). The research (reports/Rail curvature and station alignment.md) puts through stations at 0–10°, 20–30° at most, with lines from other sides meeting at a junction outside and running in together. Fix: after straightening, `squareEnds` re-routes a stretch whose first cell is over 30° off the axis of a station other lines use, leaving within 30° of the axis (on track already there out to a junction where the axis cells are taken), at most 1.15× the ground cost, by the same drawn end, and not at a station where another line comes in side-on (its drawn end could flip). Stage 1 is untouched, so no world changes its stations, lines or detours. Okintelle: Pakanaskia's line runs out on the Towasi track, branches, and sweeps west of the river (73 → 83 km, one bridge). Sharp station turns 59 → 52 over six worlds. Rail tests unchanged (26 of 297). Tried and dropped: refusing starts/arrivals over 60° (owner world 102 → 81 stations), a 30° first try with fallback (network re-ordered, Okintelle lost its station, 1,168 km detours), a squared off-axis charge (same).
- [ ] Junction bends (owner 2026-11-22: "an almost exact 90 degree turn where Pakanaskia meets the line ... you just moved it off of a station"). Measured as the most a drawn stretch turns within any 3 km: six worlds 43 (9afabdc) → 38. Done: a branch leaves the track where it turns least within the junction cell, and runs beside it up to 2.5 km before curving (1.2 km, 400 m where that would cross the track); Okintelle–Pakanaskia's turn off the Towasi track goes from 70° in 0.7 km to 64° over about 4 km. Still open: it is 61° within 3 km, because the junction cell begins 7 km out, where the Towasi track has already swung from 243° to 215°. A sweep needs the branch to part from the track just beyond Okintelle's platforms (the York pattern); drawing the junction there (tried) breaks the junction-cell test and makes drawn lines cross or re-enter cells on five worlds, so it needs the branch's cells to change with it. A stronger turning charge in stage 2 changes nothing (the bend is geometric).
- [x] Junction bends, station wiggles, Chaoxian (owner 2026-11-22). (1) A branch may part from the track just beyond its station's platforms (still in the station's cell, where the junction cell borders it): Okintelle–Pakanaskia leaves along Okintelle's axis, parts 1.8 km out and sweeps 243° → 349° with no tight turn. The junction emitter tries every point (not 8) and refuses a branch that crosses any drawn track; where the track it leaves cuts the corner of the junction cell, the branch leaves where it passes closest. The curve off a junction's throat is held to the ground, not the cells (it was cut to the minimum radius). (2) Stage 2 slides each chosen gate along its edge where that is cheaper (no measurable time): the wobble into Pakanaskia is gone. (3) A station two tracks run through takes its axis from the line as finally laid (Natchillicoo: 31° → 163°/343°, no jog). (4) A line that ends at a station may instead join one of its tracks facing away and run on to that track's far end where that is the end of a line: the Abilley line now runs on to Jing and stops there (service … Abilley > Jing), merging 62° over about 9 km, instead of looping round Chaoxian onto Changzi. Rail tests: fork test counts a branch parting in its station's cell, or within the fork cell's reach (updated per this ruling). Six worlds: stations, lines, detours unchanged; tight turns (3 km) 43 → 35; no crossings or corners; 25 of 297 rail tests fail (same set). Follow-up: a re-routed stretch is pulled tight right into a station that then has just two tracks (its axis comes from them), within the station limit and no more bent than before: Abilley's bend through the station 68° → 44°, split either side. Where a line may run on along a track to a line's end, it is not offered joining that track to turn back into its own station (the Chaoxian loop); that overlap is priced at 0.6 of new line. Tried and dropped: 6 km station throats (Chee's turn gentler, but sharp turns elsewhere 35 → 48); counting one other track as "square" when carrying straight on, for every station (owner world lost a station, new hooks). Left: Chee is a junction where Monks–Natchillicoo turns 80° (curve about 2.6 km radius right past the platforms, under 45° in any 3 km); a wider sweep needs the Natchillicoo line to share the Mabihka track out of Chee, which means re-routing stretches whose first cell is square (a wider trigger, owner's call). The Jing merge (62° over about 9 km) follows the lowland near Chaoxian; merging nearer Jing costs more on the ground. Then: at a station that ends with just two tracks (this line through it, or this line ending beside one other line's track), square means carrying straight on within 45°, not meeting its planned axis (the axis is recomputed from the two); the re-route allowance is 1.25× (owner world sharp turns 11 → 9; six worlds 35 → 34; same 25 rail tests). Kremenezhere–Izbov still leaves 41°, swings to 101° within 5 km and back north: Kremenezhere is on the coast with sea to the north; the coastal cell to the north-east is a valid way in but the route along the coast costs more than 1.25× the line's way east and then north, so it is not taken.
- [ ] Audit (2026-11-23, after smoothing). Sharp turns (over 60° within 3 km of drawn line), six worlds 33; owner world 8: Monks–Wintella 117° (Wintella's first cell lies due north of Monks, square across its axis; leaving by either end hooks; the only square cells carry the Chee and Kasi tracks, and no route sharing the Kasi track out meets Wintella's own two-track rule within the allowance), Tanost–Fornorienel 92° (re-route barred: another line comes into Tanost side-on and could flip ends), Anost–Tanost 70°, Alinda–Tire 64° (13 km out), Walbeck–Saugsburg, Elen–Menbornborms, Petara–Hedelkovara, Term–Shan ~61°. Kremenezhere–Izbov: the coastal way in costs more than 1.25×; a larger allowance for sharper hooks caused a 573 km detour on rescale. A 1.6× allowance only where a stretch meets its station more than 60° off left Kremenezhere unchanged and gave rescale a winding stretch (Shira–Lissora 1.69×) and a new stop-short (Pinskov): dropped. Kremenezhere's two cricks (41° → 102° at the station, 104° → 48° 13 km out) are still open; Alinda–Tire's crick at 12 km comes from its cells zigging right then left, which gate smoothing cannot reach (a distance-based station exclusion for smoothing broke the no-crossing test: dropped). Tried and dropped: either end at a hairpin (no change), a relaxed arrival at ends already bent (fixed Mart's stop-short but redrew Nerelagia–Okintelle and Kremenezhere–Izbov worse through the recomputed two-track axes). Bowed stretches (rail-traceable "drawn straight, not in an arc"): owner world 44; the test calls a straight line open when its cells keep the ruling grade, while straightening (owner ruling 2026-11-20) needs it no dearer on the ground, so most are the ruling, not defects. Wobbles 45.
- [x] Smoothing (owner 2026-11-22: "fewer wobblies on the tracks"). Measured as back-and-forth swings of a drawn stretch's heading of 3° or more whose turning points lie under 15 km apart: six worlds 73 → 45. Stage 2, after the gates slide to the cheapest place, slides each gate again (5 sweeps) to cut the bending at it and its neighbours where that raises the ground cost of its two chords by at most 6% and breaks no rule; gates beside a station or junction (the first and last three layers) stay put, and a stretch whose smoothed line would cross a line already drawn is laid unsmoothed. No measurable time. Remaining wobbles are mostly in shared runs and station throats (gates that do not move).
- [x] Rivers (owner 2026-11-22: Abilley–Natchillicoo–Chee "the same curve double river problem as Pakanaskia-Okintelle", drawing anc-curve.png). Each cell a drawn river passes through is a river cell; in re-routes a step into one costs a bridge (5 km) and a stretch through two cells of the same river is re-routed; straightening counts river cells too. The line now runs east of the river from Abilley to Natchillicoo, crosses at the station and stays west of it to Chee, curving into Chee from the west. Guards: a re-route is no longer than 1.35 × the straight line between its stations (unless the old way was longer; a run-on to a line's end is exempt), one made only to keep off a river at most 1.1 × as long as it was; at a station where another line's dead-end spur hangs on this line alone, the re-route must leave the spur and the stretch at least 100° apart 15 km out (else the spur is dropped: Bixian–Jingxianyuji). Tried and dropped: a larger allowance for sharper hooks (rescale Jiuquang~Dunhuang 573 km detour). Six worlds: stations, lines, detours unchanged; sharp turns 34; 25 rail tests fail (same set). Checkpoint.
- [x] Re-routed stretches pulled tight (owner 2026-11-22: Pakanaskia's line "curving towards Okintelle then back out to curve back in"): `squareEnds` ran after the straightening pass, so its re-routes kept the search's zig-zag of cells and the drawing wove through them (±10° over 20 km). Each re-route is now straightened between its square ends with the straightening pass's rules (open ground, no dearer, clear of other track and towns). Okintelle–Pakanaskia now bends one way only, 215° → 347°, apart from a 6° wobble in the last 6 km into Pakanaskia. Stations, lines and detours unchanged on every world; tight turns (3 km) 38 → 36; rail tests 26 → 25 (mediterranean density now passes). Checked in the browser.
- [ ] Junction chords counted idle by the fastest-journey test: owner world Changzi–Abilley, archipelago Acaia–Ornaia (also 1.40× straight: a V round Balsaplia, which the planner pairs with Nympha).
- [ ] Remaining 150 km detours on the owner world (Tanascaid~Thal, Kasi~Toqua, Derdahlingk~Yara) are network shapes (a U at Towasi, three sides of a square, Dewlemagnol off the network), not drawing faults.
- [ ] Making the planner's own through-running check read track sides 30 km out (as the drawing does) was tried and reverted: owner world 99 → 95 stations.
