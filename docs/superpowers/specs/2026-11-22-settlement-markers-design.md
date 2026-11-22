# Settlement markers by administrative rank

**Intent.** Owner (2026-11-22): the map needs a better way to tell kinds of city apart — "Capitals should be represented by a star, regional seats the dot with a circle … etc."

**Today.** Two analytic SDF glyphs in `packages/tiles/src/sdf-atlas.ts`: capitals get a dot in a ring; every other tier gets the same hollow ring, only its size varies (`symbol-buffer.ts`, by category 1–4).

**Design (approved).** One glyph per `administrativeTier`, sizes still scaling by tier as now:

| Tier | Category | Symbol |
|---|---|---|
| capital | 4 | solid five-point star |
| provincial (regional seat) | 3 | dot in a circle (today's capital glyph) |
| municipal (local seat) | 2 | solid dot |
| none | 1 | small hollow circle |

**Goals.** Rank readable at a glance in every theme. **Non-goals:** no generator/data changes; no population-based symbols (rank only, atlas convention — a big non-seat town keeps the hollow circle). **Anti-goal:** symbols that blur together at small sizes.

**Approaches.** (1) New analytic SDF glyphs in the atlas, picked by category — chosen: fits the existing pipeline, all themes share it. (2) Shader-drawn shapes per category — more GPU code for no gain. (3) Font glyphs (★●○) — depend on font coverage, inconsistent stroke.

**Left to the builder.** Exact radii/ink weights so each reads at its size; verify in the browser on the owner world at several zooms.
