# Rail TODO: free alignment on the real ground

Branch `feat/wave-2a-economy-roads`. Nothing is pushed or merged.

- **Spec:** `docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md`
- **Plan:** `docs/superpowers/plans/2026-11-20-rail-free-alignment.md`
- **Detailed ledger** (git-ignored, on disk only): `.superpowers/sdd/2026-11-20-rail-free-alignment/progress.md`, with per-task reports beside it.

## What the owner asked for

- Lines are never required to pass through cell centres.
- Every slope, climb, tunnel and height is measured on the real ground (`groundElevationAt`, the same field as the contours).
- Lines are straightened only where it is no dearer.
- Turning limits are the real ones from research.
- Chaoxian is a through junction: the Monks train calls there on its way to Jing.
- Lines share track freely.

## State right now (2026-11-21)

**The current tip `bc03758` is a checkpoint and is worse than before the work started.**

| Measure | Before (babf082) | Now (bc03758) |
|---|---|---|
| Rail rebuild time, owner world | ~6 s | ~135 s (22×; budget is 3×) |
| Rail tests failing | 47 | 86 (last full run, before 3 later fixes) |
| continents-2026 / owner network | 109 lines, 12,433 km | 81 lines |
| Tunnels on any test world | some | none |
| Huashan, Bixian, Aniquet, Tiao on rail (owner world) | yes | no |
| Monks train through Chaoxian | no | no |

A speed round is in progress: it moves the fine search to line acceptance, as the spec says, and stops searches that are bound to fail. If it doesn't bring both speed and the network back, the fallback is to return to `b9dda5d` (Tasks 1–3, reviewed and clean) and rethink Task 4+5.

## Done

- [x] **Task 1: ground profile of a piece of line.** `rail-ground.ts`, `groundProfileOfPiece`. Commits ae1171d, 45593c0. Reviewed and clean.
- [x] **Task 2: stage 1 prices each step on the ground.** Commits 7b8bbb1, fc259fb, 4570da8, 3d88bb9. Reviewed and clean.
  - Climb, sustained grade, highest point and tunnel metres now come from the ground profile.
  - A drawn tunnel over its length cap blocks that step and forces a re-plan.
  - **Cost: 7 tests newly red.** A per-term test traced them to the honest tunnel metres, climb charge and ground grade. The highest-point term caused nothing.
- [x] **Task 3: stage 2, the fine alignment search.** `rail-alignment.ts`, `layAlignment`. Commits 6baff6e, e6eb8c8, a1eb549, b9dda5d. Reviewed and clean.
  - It lays a free polyline on a 3.7 km lattice.
  - Minimum curve radii are real: 300 m main line, 190 m mountain, 120 m branch.
  - It applies the stage 1 height and ground rules, short bridges, tunnels within their cap, and exact maths functions.
  - On the owner world it lays Huashan–Bixian round the hills, with highest ground about 235 m (target ≤ 510 m).
- [~] **Task 4+5: the laid line becomes the track and is drawn as laid.** Checkpoint commit bc03758. **Not reviewed; over budget.**
  - `pullTight` and centre-fed smoothing are removed.
  - Cells are derived from the drawn line.
  - Stage 2 failures are re-searched with the failed step blocked.

## To do

- [ ] **Speed round for Task 4+5** (in progress). Target: owner-world rail rebuild ≤ ~18 s, without cutting any rule.
- [ ] **Decide:** keep Task 4+5 or roll back to b9dda5d, based on speed, network size, test count and the owner checks.
- [ ] **Review Task 4+5** (spec and quality), then a fix loop.
- [ ] **Task 6: real turning at stations and junctions.**
  - Add `STATION_TURN_RULES` (through 10°, big city 30°, branch leaves at 5°, facing direction read 1–3 km out, never more than 90° back) and `continuingTrackAt`.
  - Lay real shared-track junctions, replacing the interim "free heading at full-axis stations" ruling.
  - Stop triangle curves taking a train past its own junction.
  - Make the Monks train call at Chaoxian on its way to Jing.
- [ ] **Task 7: services read real track and share it.**
  - Read the through-running direction 1–3 km out.
  - Let two lines converging on one onward track both run on along it.
- [ ] **Task 8: world-wide standards, owner checks, golden fixture.** Covers curvature per km, net heading change over 15 km, the "within 5% of the cheapest line" climb test, the full suite against the baseline, timing against 3×, and a browser check on :5173.
- [ ] **Final whole-branch review**, then the owner decides push or merge.

## Owner checks (spec "How it is checked"), all currently failing

- [ ] Huashan–Bixian: highest ground ≤ 510 m. The line doesn't exist now.
- [ ] Out of Bixian: no heading swing on flat ground. Bixian has no rail now.
- [ ] Aniquet–Tiao: highest ground ≤ about 350 m. Neither town has rail now.
- [ ] The Monks train calls at Chaoxian. The Abilley–Chaoxian line is refused.

## Questions for the owner

1. **Flat ground out of Bixian.**
   - The spec describes the complaint as the heading swinging back and forth.
   - The plan's test is stricter: at most 10° in any 5 km within 20 km.
   - Stage 2 makes one 24.6° bend 5.7 km out to go round hills. That is within the spec's research figures, but it fails the plan's test.
   - The test is kept red. Which meaning do you want?
2. **Cell-centre grade tests.**
   - Four existing tests still measure grade between cell centres; for example, route 626 is at 3.51% between centres.
   - The spec says cell-centre heights are no longer used for rail grades, and the laid line holds the ruling gradient on the real ground.
   - Should those tests be rewritten to measure the drawn line on the ground?
3. **Network shrink.**
   - Honest ground pricing makes fewer lines worth building: Task 2 cut one test world from 109 lines to 84, before Task 4+5.
   - Should the network be this small, or should the economics or the rules be revisited?

## Rulings made overnight (each is in the ledger with its reason)

- Tasks 4 and 5 merged into one task, because Task 4's tests need Task 5's drawing.
- Task 2's 7 red tests stay red and are carried to later tasks. They are never bent.
- Stage 2 follows stage 1's rules: the 2,800 m cutoff, height tiers, ground multipliers and short bridges.
- Station headings point outward from the station. A station's heading is its existing track's axis; a station with no track has none.
- Until Task 6, a line joining a station that already has track in both directions has a free heading, and the existing junction-angle rule applies.
- When the fine search fails, it is retried with the failed step blocked, up to 3 times, before the leg fails.
