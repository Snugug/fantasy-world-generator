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
- [ ] Owner world: Puts (26,793, provincial seat), Suzdal and Kurosladogda lost rail (babf082 had them on the Yingzixiangz–Izbov coastal link and Puts–Yanovgorskol). The planner refuses Puts–Kurosladogda–Ugano (Kurosladogda~Pinsk 202 km by rail, 98 km straight) and the direct Kurosladogda–Pinsk link (track density near Pinsk). Proposed: let the line join Pinsk–Ugano at a junction.
- [ ] Junction chords counted idle by the fastest-journey test: owner world Changzi–Abilley, archipelago Acaia–Ornaia (also 1.40× straight: a V round Balsaplia, which the planner pairs with Nympha).
- [ ] Remaining 150 km detours on the owner world (Tanascaid~Thal, Kasi~Toqua, Derdahlingk~Yara) are network shapes (a U at Towasi, three sides of a square, Dewlemagnol off the network), not drawing faults.
- [ ] Making the planner's own through-running check read track sides 30 km out (as the drawing does) was tried and reverted: owner world 99 → 95 stations.
