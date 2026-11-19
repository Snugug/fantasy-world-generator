# Wave 2 Track 2C — Tabbed World Atlas, Realm Controls & Units Tab

**Date:** 2026-11-17
**Branch / worktree:** `feat/wave-2c-atlas-ui` / `.worktrees/wave-2c-atlas-ui`
**Scope:** `@fantasy-maps/app` only. No generator, core, tiles, or renderer changes (avoids conflict with Track 2A).

## Goal

Reorganise the World Atlas panel into three tabs (**Geography · Realms · Units**), expose the
world-level realm and transport-technology generation parameters, move measurement units out of
Style & Layers, and add user-editable travel speeds per transport mode.

## Out of scope (moved to Track 2D in `TODO.md`)

- Feature Inspector: settlement tech level, culture, architectural style, `religionShares`, trade
  `surplusDeficit` / `tradeThroughput` (needs `cultures` on `WorldSummary` and 2A/2B data).
- Polity edit controls (dominant culture `architecturalStyle`, name stems, `stateReligionId`).
- Per-country transport technology (core schema + generator change; follows 2A).
- Any use of travel speeds (travel times, scale-bar times, route planner).
- Realm tech summary (dropped).

Already done in Wave 1C and therefore not part of this work: independent **Country Labels** and
**City Labels** overlay toggles.

## 1. Atlas shell

- `GeneratorPanel.svelte` keeps the collapsible "World Atlas" header and collapsed 38×38 button,
  and renders an ARIA tab strip below the header: `role="tablist"` with three `role="tab"` buttons
  (`aria-selected`, `aria-controls`, roving `tabindex`; ←/→/Home/End move focus and select) and one
  `role="tabpanel"` for the active tab.
- Tab bodies are separate components in `packages/app/src/lib/components/atlas/`:
  `AtlasGeographyTab.svelte`, `AtlasRealmsTab.svelte`, `AtlasUnitsTab.svelte`.
- The error banner stays in the shell, below the tab panel, so it is visible on every tab.
- The visible `"N realms · N settlements · N rivers"` text is removed. The hidden
  `data-testid="world-summary"` element and its `data-*` attributes remain (E2E depends on them),
  rendered once regardless of expanded/collapsed state.
- Active tab is persisted in `ui.panels` as `atlasTab: 'geography' | 'realms' | 'units'`.
  `ui.panels` → **v2**; migration from v1 adds `atlasTab: 'geography'`.
- Test IDs: `atlas-tab-geography`, `atlas-tab-realms`, `atlas-tab-units`.

## 2. Geography tab

Contents, in order, all existing controls with unchanged behaviour and test IDs:

1. Seed input + lock button and **New Map** button.
2. `TemplatePicker`.
3. Dimensions (format cards + Rotate).
4. Map Width slider.
5. Latitude Band + Regime selects.

## 3. Realms tab

- **Number of states** — number input (`data-testid="polity-count-input"`), integer 1–64.
- **Burgs** — **Auto** switch (`data-testid="settlement-count-auto"`) and, when Auto is off, a
  number input (`data-testid="settlement-count-input"`), integer 1–500. Turning Auto off seeds
  the input with the current world's actual settlement count.
- **Transport technology** — three switches: Rail (`transport-tech-rail`), Airships
  (`transport-tech-airship`), Teleportation Circles (`transport-tech-teleportation`).
- **Commit semantics:** number inputs keep a local draft and commit on Enter / change (same pattern
  as the seed); switches commit immediately. Every commit updates the store and performs a **full
  regenerate with the current seed** (there is no selective rebuild entrypoint yet). Controls are
  disabled while generating. Invalid drafts revert to the stored value.
- Until Track 2A lands, the generator ignores `transportTech`; toggles are persisted and sent in
  the `generate` params but do not change output yet.

### Persistence

- `world.settings` → **v3**: adds `transportTech: { rail: boolean; airship: boolean; teleportation: boolean }`,
  default all `true` (matches `DEFAULT_TRANSPORT_TECH`). Migration: v1 → apply existing v1 → v2
  rule then add default `transportTech`; v2 → add default `transportTech`.
- `worldFingerprint` includes `transportTech`.
- `world.recipe` → **v3**: its `base` is a `WorldSettings`. Migration from v2 adds default
  `transportTech` to `base` (generator output is unchanged by this work, so a v2 recipe still
  replays to the same world). v1 recipes still hydrate to `null`.
- The store passes `polityCount`, `settlementCount`, and `transportTech` in every `generate`
  request (including recipe replay).

## 4. Units tab

- Distance (`distance-unit-metric` / `distance-unit-imperial`) and temperature
  (`temp-unit-celsius` / `temp-unit-fahrenheit`) segmented controls move here from
  `StyleAndLayersPanel.svelte`, test IDs unchanged. Style & Layers keeps Map Style + Cartographic
  Overlays only.
- **Travel speeds** — one row per mode with a number input in **km/h** (metric) or **mph**
  (imperial), following the active distance unit:

  | Mode | Test ID | Default (km/h) |
  |---|---|---|
  | Sea | `travel-speed-sea` | 9 |
  | River | `travel-speed-river` | 6 |
  | Trail | `travel-speed-trail` | 4 |
  | Unpaved road | `travel-speed-unpaved-road` | 5 |
  | Paved road | `travel-speed-paved-road` | 7 |
  | Rail | `travel-speed-rail` | 60 |
  | Airship | `travel-speed-airship` | 90 |

  Teleportation is excluded (instant). Values are stored in km/h; display is rounded to one
  decimal place in the active unit. Valid range 0.1–2000 km/h; invalid input reverts. A
  **Reset to defaults** button (`travel-speed-reset`) restores the table.
- Speeds are persisted in a new slice **`ui.travelSpeeds`** v1
  (`Record<TravelMode, number>` in km/h) and are not consumed anywhere else yet.

## 5. Helpers (pure, unit-tested) — `studioHelpers.ts`

- `TRAVEL_MODES` (ordered tuple), `TravelMode`, `TRAVEL_MODE_LABELS`, `DEFAULT_TRAVEL_SPEEDS_KMH`.
- `kmhToDisplay(kmh, distanceUnit)`, `displayToKmh(value, distanceUnit)`, `formatSpeedUnit(distanceUnit)`.
- `parseCountDraft(draft, min, max): number | null`.

## 6. Testing

- **Unit (vitest):** `ui.panels` v1→v2 migration and validation; `world.settings` v1→v3 and
  v2→v3 migrations and validation; `world.recipe` v2→v3 migration; `ui.travelSpeeds` validation
  and defaults; speed conversion round-trip; `parseCountDraft` bounds.
- **E2E (`app.spec.ts`):** tab switching with keyboard; active tab persists across reload; seed and
  New Map live on Geography; unit toggles live on Units and still drive ScaleHud/Map Width; editing
  a travel speed persists across reload and converts when switching units; Auto → manual burgs
  regenerates with the requested count; transport toggles persist across reload; existing
  `world-summary` assertions updated for the removed visible text.
- `pnpm build`, `pnpm test`, `pnpm test:e2e`, plus a visual browser check of all three tabs at
  desktop and narrow widths.
