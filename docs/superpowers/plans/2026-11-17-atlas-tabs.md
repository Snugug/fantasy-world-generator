# Tabbed World Atlas (Track 2C) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the World Atlas into Geography · Realms · Units tabs, expose realm/burg/transport-tech generation params, move units out of Style & Layers, and add persisted per-mode travel speeds.

**Architecture:** Pure helpers + persistence slices first (unit-tested), then store state/setters, then Svelte components (`GeneratorPanel` becomes a tab shell over three tab components), then E2E. All changes live in `packages/app`.

**Tech Stack:** Svelte 5 runes, TypeScript, Vitest, Playwright, IndexedDB slice registry (`defineSlice`).

**Spec:** [2026-11-17-atlas-tabs-design.md](../specs/2026-11-17-atlas-tabs-design.md)

## Global Constraints

- Only `packages/app` changes. No core/generator/tiles/renderer edits.
- Node/pnpm live in `~/.volta/bin`; run commands as `/home/snugug/.volta/bin/pnpm …` from the worktree root.
- Unit tests: `pnpm test` (root vitest). E2E: `pnpm --filter @fantasy-maps/app test:e2e`.
- Existing test IDs keep their names (`seed-input`, `seed-lock-button`, `new-map-button`, `distance-unit-*`, `temp-unit-*`, …).
- Slice versions: `ui.panels` v2, `world.settings` v3, `world.recipe` v3, `ui.travelSpeeds` v1.
- Travel speed defaults (km/h): sea 9, river 6, trail 4, unpaved-road 5, paved-road 7, rail 60, airship 90; valid 0.1–2000.
- Counts: states 1–64, burgs 1–500.

---

### Task 1: Pure helpers (travel modes, speed conversion, count drafts)

**Files:**
- Modify: `packages/app/src/lib/studioHelpers.ts` (append)
- Test: `packages/app/test/studio-helpers.test.ts` (append)

**Interfaces — Produces:**
```ts
export const TRAVEL_MODES: readonly ['sea','river','trail','unpaved-road','paved-road','rail','airship'];
export type TravelMode = (typeof TRAVEL_MODES)[number];
export const TRAVEL_MODE_LABELS: Record<TravelMode, string>;
export type TravelSpeedsKmh = Record<TravelMode, number>;
export const DEFAULT_TRAVEL_SPEEDS_KMH: Readonly<TravelSpeedsKmh>;
export const MIN_TRAVEL_SPEED_KMH = 0.1; export const MAX_TRAVEL_SPEED_KMH = 2000;
export const KM_PER_MILE = 1.609344;
export function kmhToDisplay(kmh: number, unit: DistanceUnit): number;   // rounded to 1 dp
export function displayToKmh(value: number, unit: DistanceUnit): number; // unrounded
export function formatSpeedUnit(unit: DistanceUnit): 'km/h' | 'mph';
export function parseCountDraft(draft: string, min: number, max: number): number | null;
```

- [ ] **Step 1: Failing tests**

```ts
describe('travel speeds', () => {
  it('lists the seven modes in display order with defaults', () => {
    expect(TRAVEL_MODES).toEqual(['sea','river','trail','unpaved-road','paved-road','rail','airship']);
    expect(DEFAULT_TRAVEL_SPEEDS_KMH).toEqual({ sea: 9, river: 6, trail: 4, 'unpaved-road': 5, 'paved-road': 7, rail: 60, airship: 90 });
  });
  it('converts km/h to the display unit rounded to 1 dp', () => {
    expect(kmhToDisplay(60, 'metric')).toBe(60);
    expect(kmhToDisplay(60, 'imperial')).toBe(37.3);
  });
  it('converts display values back to km/h', () => {
    expect(displayToKmh(10, 'metric')).toBe(10);
    expect(displayToKmh(10, 'imperial')).toBeCloseTo(16.09344, 5);
  });
  it('names the speed unit', () => {
    expect(formatSpeedUnit('metric')).toBe('km/h');
    expect(formatSpeedUnit('imperial')).toBe('mph');
  });
});
describe('parseCountDraft', () => {
  it.each([['12', 12], [' 7 ', 7], ['1', 1], ['64', 64]])('accepts %s', (d, n) => expect(parseCountDraft(d, 1, 64)).toBe(n));
  it.each(['', '0', '65', '2.5', 'abc', '-3'])('rejects %s', (d) => expect(parseCountDraft(d, 1, 64)).toBeNull());
});
```

- [ ] **Step 2:** `pnpm test packages/app/test/studio-helpers.test.ts` → FAIL (imports missing).
- [ ] **Step 3: Implement**

```ts
export const TRAVEL_MODES = ['sea','river','trail','unpaved-road','paved-road','rail','airship'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];
export type TravelSpeedsKmh = Record<TravelMode, number>;
export const TRAVEL_MODE_LABELS: Record<TravelMode, string> = {
  sea: 'Sea', river: 'River', trail: 'Trail', 'unpaved-road': 'Unpaved road',
  'paved-road': 'Paved road', rail: 'Rail', airship: 'Airship',
};
export const DEFAULT_TRAVEL_SPEEDS_KMH: Readonly<TravelSpeedsKmh> = Object.freeze({
  sea: 9, river: 6, trail: 4, 'unpaved-road': 5, 'paved-road': 7, rail: 60, airship: 90,
});
export const MIN_TRAVEL_SPEED_KMH = 0.1;
export const MAX_TRAVEL_SPEED_KMH = 2000;
export const KM_PER_MILE = 1.609344;
export function kmhToDisplay(kmh: number, unit: DistanceUnit): number {
  const v = unit === 'imperial' ? kmh / KM_PER_MILE : kmh;
  return Math.round(v * 10) / 10;
}
export function displayToKmh(value: number, unit: DistanceUnit): number {
  return unit === 'imperial' ? value * KM_PER_MILE : value;
}
export function formatSpeedUnit(unit: DistanceUnit): 'km/h' | 'mph' {
  return unit === 'imperial' ? 'mph' : 'km/h';
}
export function parseCountDraft(draft: string, min: number, max: number): number | null {
  const t = draft.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}
```
(If `KM_PER_MILE` already exists in the file, reuse it instead of redeclaring.)

- [ ] **Step 4:** re-run → PASS.
- [ ] **Step 5:** `git commit -am "feat(app): travel mode speed and count-draft helpers"`

---

### Task 2: Persistence slices (`ui.travelSpeeds` v1, `ui.panels` v2, `world.settings` v3, `world.recipe` v3)

**Files:**
- Create: `packages/app/src/lib/persistence/slices/ui-travel-speeds.ts`
- Modify: `slices/index.ts`, `slices/ui-panels.ts`, `slices/world-settings.ts`, `slices/world-recipe.ts`, `persistence/recipe.ts` (`generateRequestFor`)
- Test: `packages/app/test/persistence-slices.test.ts`, `packages/app/test/world-recipe.test.ts`

**Interfaces — Produces:**
```ts
// ui-travel-speeds.ts
export function isTravelSpeeds(v: unknown): v is TravelSpeedsKmh;
export const uiTravelSpeedsSlice; // key 'ui.travelSpeeds', v1, defaults { ...DEFAULT_TRAVEL_SPEEDS_KMH }
// ui-panels.ts
export const ATLAS_TABS = ['geography','realms','units'] as const;
export type AtlasTab = (typeof ATLAS_TABS)[number];
export interface UiPanels { …existing; atlasTab: AtlasTab }
export const uiPanelsSliceDef: SliceDefinition<UiPanels>; // v2, migrate v1 → atlasTab 'geography'
// world-settings.ts
export interface WorldSettings { …existing; transportTech: TransportTechParams }
// world-recipe.ts
export const worldRecipeSliceDef; // v3, migrate v2 → base.transportTech default
export function migrateWorldRecipe(stored: unknown, fromVersion: number): WorldRecipe | null | undefined;
```

- [ ] **Step 1: Failing tests** — in `persistence-slices.test.ts`:
  - add `['transportTech missing', { transportTech: undefined }]`, `['transportTech non-boolean', { transportTech: { rail: 1, airship: true, teleportation: true } }]` cases to the `world.settings` table;
  - `table('ui.travelSpeeds', isTravelSpeeds, () => uiTravelSpeedsSlice.value, [['sea zero', { sea: 0 }], ['rail too fast', { rail: 5000 }], ['airship NaN', { airship: Number.NaN }], ['missing trail', { trail: undefined }]])`;
  - add `['unknown atlasTab', { atlasTab: 'politics' }]` to the `ui.panels` table;
  - migrations, using the same `MemoryBackend` + `SliceRegistry` pattern as the existing "migrates v1 settings" test:
    - world.settings v1 record → hydrates with `settlementCount: 'auto'` and `transportTech` all true;
    - world.settings v2 record (current defaults minus `transportTech`) → hydrates with `transportTech` all true and other fields intact;
    - ui.panels v1 record `{ atlasExpanded: false, layersExpanded: true, biomeGuideOpen: false, templatePickerOpen: false }` → hydrates with `atlasTab: 'geography'` and the other fields intact.
  - `worldFingerprint` differs when only `transportTech.rail` differs.
  - In `world-recipe.test.ts`: `migrateWorldRecipe({ base: v2Base, edits: [{ type: 'rotate', quarterTurnsCw: 1 }] }, 2)` returns the recipe with `base.transportTech` all true and edits unchanged; `migrateWorldRecipe(x, 1)` returns `undefined`; `generateRequestFor(settings).params.transportTech` equals `settings.transportTech`.

- [ ] **Step 2:** `pnpm test packages/app/test` → FAIL.
- [ ] **Step 3: Implement**

`ui-travel-speeds.ts`:
```ts
import { DEFAULT_TRAVEL_SPEEDS_KMH, MAX_TRAVEL_SPEED_KMH, MIN_TRAVEL_SPEED_KMH, TRAVEL_MODES, type TravelSpeedsKmh } from '../../studioHelpers';
import { defineSlice } from '../registry';

export function isTravelSpeeds(v: unknown): v is TravelSpeedsKmh {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return TRAVEL_MODES.every((m) => {
    const s = r[m];
    return typeof s === 'number' && Number.isFinite(s) && s >= MIN_TRAVEL_SPEED_KMH && s <= MAX_TRAVEL_SPEED_KMH;
  });
}
export const uiTravelSpeedsSlice = defineSlice<TravelSpeedsKmh>({
  key: 'ui.travelSpeeds', version: 1,
  defaults: () => ({ ...DEFAULT_TRAVEL_SPEEDS_KMH }),
  validate: isTravelSpeeds,
});
```
Export it from `slices/index.ts`.

`ui-panels.ts`: add `ATLAS_TABS`, `AtlasTab`, `atlasTab` field (validated with `ATLAS_TABS.includes`), defaults `atlasTab: 'geography'`, `version: 2`, and
```ts
migrate: (stored, from) => {
  if (from !== 1 || typeof stored !== 'object' || stored === null) return undefined;
  const next = { ...(stored as Record<string, unknown>), atlasTab: 'geography' };
  return isUiPanels(next) ? next : undefined;
},
```
Export the definition as `uiPanelsSliceDef` and keep `uiPanelsSlice = defineSlice(uiPanelsSliceDef)`.

`world-settings.ts`: import `DEFAULT_TRANSPORT_TECH`, `type TransportTechParams` from core; add `transportTech` to the interface; validator:
```ts
const isTransportTech = (v: unknown): v is TransportTechParams =>
  isObject(v) && typeof v.rail === 'boolean' && typeof v.airship === 'boolean' && typeof v.teleportation === 'boolean';
// in isWorldSettings, before the final return:
if (!isTransportTech(v.transportTech)) return false;
```
Migration:
```ts
function migrateWorldSettings(stored: unknown, fromVersion: number): WorldSettings | undefined {
  if (!isObject(stored) || (fromVersion !== 1 && fromVersion !== 2)) return undefined;
  const next: Record<string, unknown> = { ...stored, transportTech: { ...DEFAULT_TRANSPORT_TECH } };
  if (fromVersion === 1) next.settlementCount = 'auto';
  return isWorldSettings(next) ? next : undefined;
}
```
`version: 3`; defaults add `transportTech: { ...DEFAULT_TRANSPORT_TECH }`; `worldFingerprint` appends `s.transportTech.rail, s.transportTech.airship, s.transportTech.teleportation`. Update the doc comment to describe v2 and v3.

`world-recipe.ts`:
```ts
export function migrateWorldRecipe(stored: unknown, fromVersion: number): WorldRecipe | null | undefined {
  if (fromVersion !== 2) return undefined;
  if (stored === null) return null;
  if (!isObject(stored) || !isObject(stored.base)) return undefined;
  const next = { ...stored, base: { ...stored.base, transportTech: { ...DEFAULT_TRANSPORT_TECH } } };
  return isWorldRecipe(next) ? next : undefined;
}
```
`version: 3`, `migrate: migrateWorldRecipe`; extend the doc comment ("v3: base gained transportTech; generator output unchanged, so v2 recipes migrate").

`recipe.ts` `generateRequestFor`: add `transportTech: { ...s.transportTech },` to `params`.

`studio-session.svelte.ts` `worldSettingsOf`: add `transportTech: { ...store.transportTech }` (the store field is added in Task 3; to keep this task compiling, add `transportTech = $state<TransportTechParams>({ ...DEFAULT_TRANSPORT_TECH })` to the store now and `this.transportTech = { ...world.transportTech }` in `init()`).

Fix any existing test fixtures that construct a `WorldSettings` literal (grep `polityCount:` under `packages/app/test`) by adding `transportTech: { rail: true, airship: true, teleportation: true }`.

- [ ] **Step 4:** `pnpm test` → PASS (whole repo).
- [ ] **Step 5:** `git commit -am "feat(app): persist transport tech, atlas tab and travel speeds"`

---

### Task 3: Store state & setters

**Files:**
- Modify: `packages/app/src/lib/worldStore.svelte.ts`, `packages/app/src/lib/persistence/studio-session.svelte.ts`

**Interfaces — Produces (on `WorldStudioStore`):**
```ts
atlasTab: AtlasTab;                       // $state
transportTech: TransportTechParams;       // $state (added in Task 2)
travelSpeedsKmh: TravelSpeedsKmh;         // $state
setPolityCount(n: number): void;          // no-op if unchanged; else regenerate (camera kept)
setSettlementCount(c: SettlementCountParam): void; // same
setTransportTech(mode: keyof TransportTechParams, on: boolean): void; // same
setTravelSpeedKmh(mode: TravelMode, kmh: number): void; // clamps to [MIN, MAX]
resetTravelSpeeds(): void;
```

- [ ] **Step 1: Implement** in `worldStore.svelte.ts`:
```ts
atlasTab = $state<AtlasTab>('geography');
travelSpeedsKmh = $state<TravelSpeedsKmh>({ ...DEFAULT_TRAVEL_SPEEDS_KMH });
// init():
this.atlasTab = panels.atlasTab;
this.travelSpeedsKmh = { ...uiTravelSpeedsSlice.value };

setPolityCount(n: number): void {
  if (this.polityCount === n && this.summary) return;
  this.polityCount = n;
  this.generate();
}
setSettlementCount(c: SettlementCountParam): void {
  if (this.settlementCount === c && this.summary) return;
  this.settlementCount = c;
  this.generate();
}
setTransportTech(mode: keyof TransportTechParams, on: boolean): void {
  if (this.transportTech[mode] === on && this.summary) return;
  this.transportTech = { ...this.transportTech, [mode]: on };
  this.generate();
}
setTravelSpeedKmh(mode: TravelMode, kmh: number): void {
  const v = Math.min(MAX_TRAVEL_SPEED_KMH, Math.max(MIN_TRAVEL_SPEED_KMH, kmh));
  this.travelSpeedsKmh = { ...this.travelSpeedsKmh, [mode]: v };
}
resetTravelSpeeds(): void {
  this.travelSpeedsKmh = { ...DEFAULT_TRAVEL_SPEEDS_KMH };
}
```
Unlike `setTemplate`, these do **not** reset `pendingInitialCamera`: same seed and terrain, so the user's camera stays put.

In `mirrorStudioToSlices`: include `atlasTab` in the panels effect (compare and assign `p.atlasTab`), and add
```ts
$effect(() => {
  const next = $state.snapshot(store.travelSpeedsKmh);
  if (JSON.stringify(next) !== JSON.stringify(uiTravelSpeedsSlice.value)) uiTravelSpeedsSlice.set({ ...next });
});
```

- [ ] **Step 2:** `pnpm test && pnpm build` → PASS.
- [ ] **Step 3:** `git commit -am "feat(app): store setters for realms, transport tech, atlas tab and travel speeds"`

---

### Task 4: Atlas tab shell + Geography tab; remove summary text

**Files:**
- Create: `packages/app/src/lib/components/atlas/AtlasGeographyTab.svelte`
- Modify: `packages/app/src/lib/components/GeneratorPanel.svelte` — shared control classes used by all tabs (`.field-label`, `.field-input`, `.field-select`, `.segmented`, `.seg-btn`, `.switch-row`, `.section-group`) live in a `.generator-panel :global(...)` block here so tab components don't duplicate them.

Shell structure (expanded branch):
```svelte
<section class="studio-panel generator-panel" aria-labelledby="generator-heading">
  <!-- existing disclosure header unchanged -->
  <div class="atlas-tabs" role="tablist" aria-label="World Atlas sections">
    {#each ATLAS_TAB_DEFS as t (t.id)}
      <button type="button" role="tab" id="atlas-tab-{t.id}" data-testid="atlas-tab-{t.id}"
        aria-selected={store.atlasTab === t.id} aria-controls="atlas-tabpanel"
        tabindex={store.atlasTab === t.id ? 0 : -1}
        onclick={() => (store.atlasTab = t.id)} onkeydown={onTabKeydown}>
        <span class="material-symbols-outlined" aria-hidden="true">{t.icon}</span>{t.label}
      </button>
    {/each}
  </div>
  <div id="atlas-tabpanel" role="tabpanel" aria-labelledby="atlas-tab-{store.atlasTab}" class="panel-body">
    {#if store.atlasTab === 'geography'}<AtlasGeographyTab {store} />
    {:else if store.atlasTab === 'realms'}<AtlasRealmsTab {store} />
    {:else}<AtlasUnitsTab {store} />{/if}
  </div>
  {#if store.errorMessage && !store.progress?.error}<div class="error-banner" role="alert">{store.errorMessage}</div>{/if}
</section>
```
`ATLAS_TAB_DEFS = [{id:'geography',label:'Geography',icon:'public'},{id:'realms',label:'Realms',icon:'castle'},{id:'units',label:'Units',icon:'straighten'}]`. Check each icon name is in the Material Symbols subset (see `packages/app/test/icon-names.test.ts` and the subset list it reads); add to the subset list if the test requires.

`onTabKeydown`: ArrowRight/ArrowLeft cycle, Home/End jump; set `store.atlasTab`, then `document.getElementById('atlas-tab-' + next)?.focus()`; `preventDefault()`.

Move seed cluster, `TemplatePicker`, dimensions block, map-width slider and climate row (with their script logic: `seedDraft`, `commitSeedDraft`, `onSeedKeydown`, `tempOffsetChoices`, `formatCardMeta`) verbatim into `AtlasGeographyTab.svelte` with their styles.

World summary: render once, outside the `{#if store.atlasExpanded}` branches:
```svelte
{#if store.summary}
  <div hidden data-testid="world-summary" …existing data-* attrs…
    data-polities={store.summary.polities.length}
    data-settlements={store.summary.settlements.length}
    data-rivers={store.summary.riverCount}></div>
{/if}
```
No text content. Delete `.summary-footer` CSS.

Tasks 4–6 are built together and committed once at the end of Task 6 (the shell imports the Realms and Units tabs).

- [ ] **Step 1:** implement shell + geography tab.
- [ ] **Step 2:** `pnpm build` → PASS.

---

### Task 5: Realms tab

**Files:** Create `packages/app/src/lib/components/atlas/AtlasRealmsTab.svelte`

```svelte
<script lang="ts">
  import { parseCountDraft } from '../../studioHelpers.js';
  import type { WorldStudioStore } from '../../worldStore.svelte.js';
  let { store }: { store: WorldStudioStore } = $props();

  const TECH = [
    { key: 'rail', label: 'Rail', icon: 'train' },
    { key: 'airship', label: 'Airships', icon: 'flight' },
    { key: 'teleportation', label: 'Teleportation Circles', icon: 'blur_circular' },
  ] as const;

  let polityDraft = $state<string | null>(null);
  let burgDraft = $state<string | null>(null);

  function commitPolity() {
    if (polityDraft === null) return;
    const n = parseCountDraft(polityDraft, 1, 64);
    polityDraft = null;
    if (n !== null) store.setPolityCount(n);
  }
  function commitBurgs() {
    if (burgDraft === null) return;
    const n = parseCountDraft(burgDraft, 1, 500);
    burgDraft = null;
    if (n !== null) store.setSettlementCount(n);
  }
  function toggleAuto(on: boolean) {
    store.setSettlementCount(on ? 'auto' : Math.max(1, store.summary?.settlements.length ?? 80));
  }
  const enterCommits = (commit: () => void) => (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
  };
</script>
```
Markup: a "Number of states" row (`input type=number min=1 max=64 data-testid="polity-count-input"`, `value={polityDraft ?? store.polityCount}`, `oninput` sets draft, `onkeydown={enterCommits(commitPolity)}`, `onchange={commitPolity}`, `disabled={store.isGenerating}`); a "Burgs" row with a switch (`input type=checkbox role=switch data-testid="settlement-count-auto" checked={store.settlementCount === 'auto'}`) labelled "Auto", and when not auto a number input `data-testid="settlement-count-input"` min 1 max 500 with the same draft pattern; a "Transport technology" group (`role="group" aria-label="Transport technology"`) with one `role=switch` checkbox per `TECH` entry (`data-testid="transport-tech-{key}"`, `checked={store.transportTech[key]}`, `onchange` → `store.setTransportTech(key, checked)`, `disabled={store.isGenerating}`), plus a muted hint: "Changing these regenerates the map with the current seed."

- [ ] **Step 1:** implement. **Step 2:** `pnpm build` → PASS.

---

### Task 6: Units tab; strip units from Style & Layers

**Files:** Create `packages/app/src/lib/components/atlas/AtlasUnitsTab.svelte`; Modify `StyleAndLayersPanel.svelte` (delete the `units-section` markup and its `.units-row`, `.segmented`, `.distance-seg`, `.seg-btn` CSS; drop `.units-section` from the border rule).

Units tab: move the two segmented controls verbatim (same test IDs). Then:
```svelte
<script lang="ts">
  import { displayToKmh, formatSpeedUnit, kmhToDisplay, TRAVEL_MODE_LABELS, TRAVEL_MODES, type TravelMode } from '../../studioHelpers.js';
  …
  let drafts = $state<Partial<Record<TravelMode, string>>>({});
  function commitSpeed(mode: TravelMode) {
    const raw = drafts[mode];
    delete drafts[mode];
    if (raw === undefined) return;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return;
    store.setTravelSpeedKmh(mode, displayToKmh(v, store.distanceUnit));
  }
</script>
<div class="section-group" role="group" aria-labelledby="travel-speeds-heading">
  <div class="section-header">
    <span id="travel-speeds-heading" class="field-label">Travel speeds</span>
    <button type="button" class="text-btn" data-testid="travel-speed-reset" onclick={() => store.resetTravelSpeeds()}>Reset to defaults</button>
  </div>
  <div class="speed-grid">
    {#each TRAVEL_MODES as mode (mode)}
      <label for="travel-speed-{mode}">{TRAVEL_MODE_LABELS[mode]}</label>
      <span class="speed-input-group">
        <input id="travel-speed-{mode}" data-testid="travel-speed-{mode}" type="number" min="0.1" step="0.1"
          class="field-input tabular" value={drafts[mode] ?? kmhToDisplay(store.travelSpeedsKmh[mode], store.distanceUnit)}
          oninput={(e) => (drafts[mode] = e.currentTarget.value)}
          onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitSpeed(mode); } }}
          onchange={() => commitSpeed(mode)} />
        <span class="speed-unit">{formatSpeedUnit(store.distanceUnit)}</span>
      </span>
    {/each}
  </div>
</div>
```
`.speed-grid { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; align-items: center; }`, inputs 72px wide.

- [ ] **Step 1:** implement. **Step 2:** `pnpm build && pnpm test` → PASS.
- [ ] **Step 3:** `git add -A packages/app/src && git commit -m "feat(app): tabbed World Atlas with Geography, Realms and Units tabs"`

---

### Task 7: E2E updates

**Files:** `packages/app/e2e/app.spec.ts`, `packages/app/e2e/persistence.spec.ts`

- [ ] **Step 1:** Replace every readiness check `toContainText('settlements', …)` on `world-summary` with `toHaveAttribute('data-settlements', /^\d+$/, …)` (same options). Replace any assertion that reads realm/settlement counts from the summary text with the `data-polities` / `data-settlements` attributes.
- [ ] **Step 2:** Before any interaction with `distance-unit-*` / `temp-unit-*` add `await page.getByTestId('atlas-tab-units').click();` and remove the preceding opening of the Style panel when it existed only to reach units. Before interacting with Geography controls after switching tabs, click `atlas-tab-geography`.
- [ ] **Step 3:** New tests in `app.spec.ts`:
```ts
test('atlas tabs switch by click and keyboard and persist across reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  const geo = page.getByTestId('atlas-tab-geography');
  await expect(geo).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('seed-input')).toBeVisible();
  await expect(page.getByTestId('new-map-button')).toBeVisible();
  await geo.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('atlas-tab-realms')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('atlas-tab-realms')).toBeFocused();
  await page.getByTestId('atlas-tab-units').click();
  await expect(page.getByTestId('distance-unit-metric')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('atlas-tab-units')).toHaveAttribute('aria-selected', 'true');
});

test('units no longer live in Style & Layers', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('toggle-style-panel').click();
  await expect(page.locator('#style-panel-body').getByTestId('distance-unit-metric')).toHaveCount(0);
});

test('travel speeds convert with units and persist', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('atlas-tab-units').click();
  const rail = page.getByTestId('travel-speed-rail');
  await expect(rail).toHaveValue('60');
  await rail.fill('100');
  await rail.press('Enter');
  await page.getByTestId('distance-unit-imperial').click();
  await expect(rail).toHaveValue('62.1');
  await page.reload();
  await page.getByTestId('atlas-tab-units').click();
  await expect(page.getByTestId('travel-speed-rail')).toHaveValue('62.1');
  await page.getByTestId('travel-speed-reset').click();
  await expect(page.getByTestId('travel-speed-rail')).toHaveValue('37.3');
});

test('manual burg count regenerates with the requested count; transport toggles persist', async ({ page }) => {
  await page.goto('/');
  const summary = page.getByTestId('world-summary');
  await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  await page.getByTestId('atlas-tab-realms').click();
  await page.getByTestId('settlement-count-auto').uncheck();
  const burgs = page.getByTestId('settlement-count-input');
  await burgs.fill('40');
  await burgs.press('Enter');
  await expect(summary).toHaveAttribute('data-settlements', '40', { timeout: 90_000 });
  await page.getByTestId('transport-tech-airship').uncheck();
  await expect(summary).toHaveAttribute('data-settlements', '40', { timeout: 90_000 });
  await page.reload();
  await page.getByTestId('atlas-tab-realms').click();
  await expect(page.getByTestId('transport-tech-airship')).not.toBeChecked();
  await expect(page.getByTestId('settlement-count-input')).toHaveValue('40');
});
```
If the generator cannot hit exactly 40 burgs on the default seed, assert the count within the §10.11 tolerance used by `cultures-and-burgs.test.ts` instead of exact equality (read that test for the tolerance).

- [ ] **Step 4:** `pnpm --filter @fantasy-maps/app test:e2e` → PASS.
- [ ] **Step 5:** `git commit -am "test(app): e2e for tabbed atlas, realms controls and travel speeds"`

---

### Task 8: Verification & TODO

- [ ] `pnpm build`, `pnpm test`, `pnpm --filter @fantasy-maps/app test:e2e` all green.
- [ ] Browser check (Chrome DevTools MCP) of all three tabs at 1440×900 and 390×844: no overflow, keyboard focus visible, error banner visible on every tab.
- [ ] Tick the four 2C items in `TODO.md`; commit `docs(todo): mark Track 2C complete`.
