# Settlement Markers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One map marker per administrative rank: capital ★, regional seat ◉, local seat ●, other towns ○.

**Architecture:** The tile symbol atlas draws markers as analytic 28×28 SDF glyphs in private-use code points; `layoutTileSymbols` picks one per feature by `category` (4 capital, 3 provincial, 2 municipal, 1 none). Replace the two glyphs with four and pick by category. Sizes per category stay as they are.

**Tech Stack:** TypeScript, vitest, WebGL2 SDF symbol shader (unchanged).

**Spec:** `docs/superpowers/specs/2026-11-22-settlement-markers-design.md`

## Global Constraints

- SDF value convention (unchanged shader): > 191 = ink (`u_textColor`), ~158–185 = ivory (`u_haloColor`), < 120 discarded.
- No generator or GeoJSON changes; all themes share the atlas.

## Review Focus

- Smallest sizes (category 1 at 6.8 px, 2 at 8 px at low zoom): ○ and ● must still read as hollow vs solid — check in the browser at zoom 4–5.
- Star at 13 px must read as a star, not a blob — points need ≥ 2 px ink at zoom 0–3.
- Markers over dark themes (hypsometric, biomes): ivory halo must keep the symbol legible.
- Label collision boxes keyed on icon size — unchanged, so no layout regressions expected; the existing symbol tests pin quad counts.

---

### Task 1: Four rank markers

**Files:**
- Modify: `packages/tiles/src/sdf-atlas.ts:4-5,55-111,142-153`
- Modify: `packages/tiles/src/symbol-buffer.ts:4,129`
- Test: `packages/tiles/test/symbols-and-hit-test.test.ts`

**Interfaces:**
- Produces: `export const RANK_MARKER_CHARS: Record<1 | 2 | 3 | 4, string>` in `sdf-atlas.ts` — `{1: '', 2: '', 3: '', 4: ''}` (keeps the two existing code points). `BURG_ICON_CHAR` / `CAPITAL_ICON_CHAR` stay exported as aliases of `[1]` and `[4]`.

- [ ] **Step 1: Write the failing test** — in the atlas test, after the existing ``/`` width checks:

```ts
const marks = [1, 2, 3, 4].map((k) => atlas.glyphs[RANK_MARKER_CHARS[k as 1 | 2 | 3 | 4]]!);
for (const g of marks) expect(g.width).toBe(28);
const texels = marks.map((g) => /* the 28×28 alpha block for g, read from atlas.alphaTexels */);
expect(new Set(texels.map((t) => t.join(','))).size).toBe(4);
const centre = (t: Uint8Array) => t[14 * 28 + 14]!;
expect(centre(texels[0]!)).toBeLessThan(191); // ○ hollow
expect(centre(texels[1]!)).toBeGreaterThan(191); // ● solid
expect(centre(texels[2]!)).toBeGreaterThan(191); // ◉ dot
expect(centre(texels[3]!)).toBeGreaterThan(191); // ★ solid
```

- [ ] **Step 2:** `pnpm --filter @fantasy-maps/tiles exec vitest run test/symbols-and-hit-test.test.ts` — FAIL (`RANK_MARKER_CHARS` not exported).

- [ ] **Step 3: Implement** `renderRankMarkerGlyph(rank: 1 | 2 | 3 | 4)` replacing `renderAnalyticalBurgGlyph`, same return shape/metrics:
  - 1 ○: today's non-capital glyph (ivory interior, ink ring r≈5.9, halo).
  - 2 ●: solid ink disc r≈6.5 with halo falloff beyond.
  - 3 ◉: today's capital ring + ivory gap, with a plain round centre dot (no star wobble).
  - 4 ★: solid ink five-point star (outer r≈11, inner r≈4.5, one point up), value from signed distance to the star polygon edges, ivory halo ~2 px outside.
  Build the atlas charset from `Object.values(RANK_MARKER_CHARS)`; in `symbol-buffer.ts` pick `RANK_MARKER_CHARS[clamp(category,1,4)]`.

- [ ] **Step 4:** rerun the test file and `pnpm --filter @fantasy-maps/tiles exec vitest run` — PASS; `tsc --noEmit` clean.

- [ ] **Step 5: Browser check** on the owner world (dev server :5173) at zoom 3, 5, 8, 11 in parchment and one dark theme; each rank distinguishable.

- [ ] **Step 6: Commit** `feat(tiles): a marker per rank — star capital, ringed dot regional seat, dot local seat, ring town`; update root `TODO.md`.
