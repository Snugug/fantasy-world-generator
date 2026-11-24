# HTML-in-Canvas Map Accessibility & Find-in-Page Design

**Date:** 2026-11-24
**Status:** Approved for planning

## 1. Goal

Make the WebGL2 fantasy world map accessible to keyboard users, screen readers, and browser Find-in-Page (`Ctrl+F`) using the **HTML-in-Canvas** API (`content="drawable"`, `drawable`, `onpaint`, `requestPaint`, `captureElementImage`, `texElementSubImage2D`, `updateElementGeometry`, `clearElementGeometry`), with a lazy-loaded CSS overlay fallback that is only imported when HTML-in-Canvas is unsupported.

Core user-facing behaviors:
- Existing WebGL2 map rendering and SDF glyph labels remain visually intact.
- Realms, cities (grouped by realm), and street-level wards & landmarks (when zoomed to `z >= 13.5`) are exposed as live semantic HTML buttons inside `<canvas content="drawable">` (or the lazy-loaded CSS fallback overlay in non-supporting browsers).
- Focusing or matching (via `Ctrl+F`) any realm, city, ward, or landmark centers it in the unobstructed map viewport (accounting for open Atlas/Layers panels), updates `FeatureInspector` telemetry, and draws a crisp visual focus indicator on the map.
- Activating (`Enter` / `Space` / click) a focused feature zooms to an appropriate framing (fit realm bounds, city street level, or ward/landmark close-up).
- The map canvas itself supports keyboard panning (`Arrow` keys) and zooming (`+`/`-`/`0`).

## 2. Architecture & Module Boundaries

### 2.1 Feature Detection & Lazy Fallback Loading
- `packages/app/src/lib/map-a11y/feature-detect.ts`
  - Exports `supportsHtmlInCanvas(): boolean` checking `typeof HTMLCanvasElement !== 'undefined' && 'content' in HTMLCanvasElement.prototype`.
  - Declares TypeScript interfaces for the HTML-in-Canvas DOM & WebGL2 extensions (`HtmlInCanvasElement`, `CanvasPaintEvent`, `CanvasElementImage`, `WebGL2HtmlInCanvasContext`) without polluting unrelated modules.
- `packages/app/src/lib/components/MapViewport.svelte`
  - Evaluates `const htmlInCanvas = supportsHtmlInCanvas()` once.
  - **When `htmlInCanvas === true`:**
    - Sets `content="drawable"` on `<canvas>`.
    - Renders `MapA11yContent.svelte` directly as children of `<canvas>`.
    - Never imports or mounts `MapA11yFallbackOverlay.svelte`.
  - **When `htmlInCanvas === false`:**
    - Omits `content="drawable"` on `<canvas>`.
    - Dynamically imports `import('./MapA11yFallbackOverlay.svelte')` inside `onMount` and mounts it as a sibling overlay wrapping `MapA11yContent.svelte`.

### 2.2 Pure Accessibility Data Model
- `packages/app/src/lib/map-a11y/model.ts`
  - Pure functions with zero DOM or WebGL dependencies:
    - `MapA11yFeature` discriminated union:
      - `{ kind: 'realm'; id: string; polityId: number; name: string; lon: number; lat: number; bounds: GeoBounds; settlementCount: number; description: string }`
      - `{ kind: 'city'; id: string; settlementId: number; polityId: number | null; name: string; realmName: string | null; tierLabel: string; population: number; lon: number; lat: number; description: string }`
      - `{ kind: 'ward'; id: string; settlementId: number; wardId: string; name: string; cityName: string; landUseLabel: string; lon: number; lat: number; description: string }`
      - `{ kind: 'landmark'; id: string; settlementId: number; institutionId: string; name: string; cityName: string; scaleLabel: string; lon: number; lat: number; description: string }`
    - `buildRealmA11yGroups(summary, cityA11yBySettlement, zoom)`:
      - Groups settlements under their polity (plus a trailing `"Unclaimed Frontier"` group if any settlement has `polityId === null` or unknown polity).
      - Sorts realms by total population descending, then name ascending.
      - Sorts cities within each realm by administrative tier (`capital` > `provincial` > `municipal` > `none`), then population descending, then name ascending.
      - Attaches wards and landmarks under their parent settlement when `zoom >= 13.5` and `cityA11yBySettlement.get(settlement.id)` is loaded (sorted alphabetically by name within wards and landmarks).
    - `computeScreenSpaceCanvasTransform(screenX, screenY, elementWidth, elementHeight, offsetY?)`:
      - Produces a `DOMMatrix` translating the element's CSS border box `(0..w, 0..h)` to be centered at `(screenX, screenY + offsetY)` in canvas CSS pixels (equivalent to `Viewport * OrthoMVP * Normalization`).

### 2.3 Worker Protocol & World Data Extensions
- `packages/app/src/worker/protocol.ts` & `packages/app/src/worker/world.worker.ts`
  - **Realm geometry in `WorldSummary`:** Add `polityGeo: Record<number, PolityGeoSummary>` where `PolityGeoSummary = { anchorLon: number; anchorLat: number; bounds: GeoBounds }`.
    - Computed once in `postGenerated()` from land cells belonging to each polity: bounding box across polity cells, and anchor chosen from the polity's interior pole / cell centroid (falling back to the polity's capital settlement coordinates, then bounds center).
  - **On-demand street-level wards & landmarks:**
    - Add `CityA11yWard = { id: string; name: string; landUse: WardLandUse; lon: number; lat: number }` and `CityA11yLandmark = { institutionId: string; localizedLabel: string; kind: InstitutionKind; scale: InstitutionScale; lon: number; lat: number }`.
    - Add worker request `{ type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number }` and response `{ type: 'cityA11y'; requestId: number; epoch: number; settlementId: number; wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }`.
    - Worker resolves geometry via existing `resolveSettlementGeometry(currentState, settlement)` and converts each ward `centroid` (`[xMeters, yMeters]`) and landmark `centroid` (`[xMeters, yMeters]`) to `[lon, lat]` via `localMetersToLonLat(settlement.lon, settlement.lat, dx, dy, currentState.meta.planetRadiusMeters)`.

### 2.4 Camera & Store Integration
- `packages/renderer/src/camera.ts`
  - Add `lonLatToScreen(lon: number, lat: number): [number, number]`: exact inverse of `screenToLonLat`, using Mercator normalized coordinates.
  - Add `centerAtInInsets(lon: number, lat: number, insets?: Partial<ViewportInsets>, zoom?: number): void`:
    - Optional zoom update (clamped `[1, 20]`).
    - Places `(lon, lat)` at the center of the unobstructed viewport rectangle `[(left + (widthPx - right)) / 2, (top + (heightPx - bottom)) / 2]` by shifting camera center in Mercator normalized space by `-((left - right) * 0.5) / worldPx` and `-((top - bottom) * 0.5) / worldPx` (matching `fitBoundsInInsets`).
- `packages/app/src/lib/worldStore.svelte.ts`
  - State:
    - `focusedFeature = $state.raw<MapA11yFeature | null>(null)`
    - `liveAnnouncement = $state('')`
    - `cityA11yVersion = $state(0)` backed by `private cityA11yCache = new Map<number, CityA11yPayload>()` and `private cityA11yInFlight = new Set<number>()`.
    - Optional `private requestRenderCallback: (() => void) | null = null` so `MapViewport` can route all store-triggered redraws through `canvas.requestPaint()` when HTML-in-Canvas is active, or `renderer.renderFrame(performance.now())` otherwise.
  - Methods:
    - `focusMapFeature(feature: MapA11yFeature, options?: { announce?: boolean }): void`:
      - Centers via `renderer.camera.centerAtInInsets(feature.lon, feature.lat, this.computeVisibleInsets())`.
      - Syncs camera state, saves camera, sets `cursorLon`/`cursorLat`, calls `inspectAt(feature.lon, feature.lat)`, updates `focusedFeature`, updates `liveAnnouncement`, and requests render.
    - `activateMapFeature(feature: MapA11yFeature): void`:
      - `realm`: `renderer.camera.fitBoundsInInsets(feature.bounds, this.computeVisibleInsets())`.
      - `city`: `renderer.camera.centerAtInInsets(feature.lon, feature.lat, this.computeVisibleInsets(), Math.max(this.zoom, 15))` and triggers `ensureCityA11y(feature.settlementId)`.
      - `ward`: `renderer.camera.centerAtInInsets(feature.lon, feature.lat, this.computeVisibleInsets(), Math.max(this.zoom, 16.5))`.
      - `landmark`: `renderer.camera.centerAtInInsets(feature.lon, feature.lat, this.computeVisibleInsets(), Math.max(this.zoom, 17.5))`.
      - Syncs camera, inspects, announces zoom action, requests render.
    - `clearFocusedFeature(): void`: clears `focusedFeature` and requests render.
    - `ensureVisibleCityA11y(): void`: when `zoom >= 13.5` and `summary` exists, checks settlements intersecting the current viewport (with small margin) and dispatches `requestCityA11y` for any not cached or in-flight.
    - `panByKeyboard(dxPx: number, dyPx: number, directionLabel: string): void`, `zoomByKeyboard(deltaZoom: number): void`, `resetViewByKeyboard(): void`: updates camera, telemetry, announcement, and requests render.

## 3. Semantic DOM, Keyboard, Find-in-Page & WebGL Focus Rendering

### 3.1 Semantic DOM (`MapA11yContent.svelte`)
Rendered inside `<canvas content="drawable">` (native path) or inside `MapA11yFallbackOverlay.svelte` (fallback path):
- **Skip link** (placed before the map locations tree, using `.visually-hidden:where(:not(:focus-within, :active))` pattern):
  - `<a href="#studio-controls-start" class="map-skip-link">Skip map locations to studio controls</a>`, where `GeneratorPanel`'s top toggle button (`data-testid="toggle-generator-panel"`) carries `id="studio-controls-start"`.
- **Landmark & heading structure:**
  - Visually hidden `<h1>Fantasy World Map</h1>`.
  - `<nav aria-label="Map locations" data-testid="map-a11y-nav">` containing `<ul role="list">` of realms:
    - Each realm `<li>`:
      - Native `<button type="button" data-map-feature-id={realm.id} data-map-feature-kind="realm" aria-description={realm.description} drawable={htmlInCanvas ? '' : undefined}>` containing `{realm.name}`.
      - Nested `<ul role="list">` of that realm's cities:
        - Each city `<li>`:
          - Native `<button type="button" data-map-feature-id={city.id} data-map-feature-kind="city" aria-description={city.description} drawable={htmlInCanvas ? '' : undefined}>` containing `{city.name}`.
          - When `zoom >= 13.5` and wards/landmarks are loaded for that city, a nested `<ul role="list">` of ward and landmark native `<button type="button">`s with `data-map-feature-id`, `data-map-feature-kind`, `aria-description`, and `drawable` (when `htmlInCanvas`), whose visible text is the ward name or landmark localized label.
- **Drawable focus indicator:**
  - `<div bind:this={focusBadgeEl} class="map-focus-badge" data-testid="map-focus-badge" aria-hidden="true" drawable={htmlInCanvas ? '' : undefined}>` rendered whenever `store.focusedFeature !== null`.
  - Displays a high-contrast brass target ring + crisp dark-ink callout pill showing the focused feature's name and secondary label (e.g., `"Capital · Valtoria"` or `"Ward · Commercial"`), respecting `prefers-reduced-motion`.
- **Polite live region:**
  - Rendered outside `<canvas>` inside `MapViewport.svelte`: `<div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-testid="map-live-region">{store.liveAnnouncement}</div>`.

### 3.2 Keyboard & Find-in-Page (`Ctrl+F`) Handling
- **Canvas keyboard controls:** `<canvas tabindex="0" aria-label="Interactive fantasy world map" aria-describedby="map-keyboard-help">`:
  - `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight`: pan by 120px (`Shift` = 320px) in the corresponding direction.
  - `+` / `=` : zoom in by `+0.8`; `-` / `_`: zoom out by `-0.8`.
  - `0`: fit full world bounds in insets.
  - Keyboard shortcuts only trigger when `event.target === canvasEl` so typing or activating controls inside panels or map buttons is never intercepted.
- **Feature focus & activation:**
  - `onfocus` on any feature `<button>` calls `store.focusMapFeature(feature)`.
  - `onclick` on any feature `<button>` (which native `<button>` fires for pointer click, `Enter`, and `Space`) calls `store.activateMapFeature(feature)`.
- **Find-in-Page (`Ctrl+F`) centering:**
  - A `document` `selectionchange` listener in `MapViewport.svelte` inspects `document.getSelection()?.anchorNode`.
  - If the anchor node (or its parent element) lies inside a `[data-map-feature-id]` button within the map a11y container, and the feature ID differs from the last matched/focused feature, it calls `store.focusMapFeature(feature)` immediately — centering the matched city/realm/ward/landmark on screen and updating telemetry + focus badge even while the Find bar is open.

### 3.3 HTML-in-Canvas WebGL2 Rendering & Geometry Sync
- **Canvas sizing (`ResizeObserver`):**
  - Instantiated once in `MapViewport.svelte`'s `onMount` (never inside `onpaint`) and disconnected on unmount.
  - Uses `{ box: 'device-pixel-content-box' }` when `typeof ResizeObserverEntry !== 'undefined' && 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype`, falling back to `Math.round(entry.contentRect.width * window.devicePixelRatio)`.
  - Updates `canvas.width`, `canvas.height`, `renderer.camera.resize(cssW, cssH)`, `store.syncCameraFromRenderer()`, and triggers a paint/render.
- **WebGL2 HTML overlay pass (`packages/renderer/src/html-overlay-pass.ts`):**
  - Compiles a minimal screen-space textured-quad shader program (alpha-blended `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`, sampling a single `RGBA8` texture).
  - Maintains `{ texture: WebGLTexture | null; width: number; height: number; uploaded: boolean }`.
  - `syncElement(canvas, element, forceUpload)`:
    1. Calls `canvas.captureElementImage(element)`. On throw (no paint record yet), calls `canvas.requestPaint()` and returns `false`.
    2. Computes `width = Math.ceil(img.width)`, `height = Math.ceil(img.height)`, calls `img.close()`. If `width <= 0 || height <= 0`, returns `false`.
    3. Allocates mutable GPU storage via `gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)` ONLY when `width`/`height` changed (or first upload), setting `TEXTURE_MIN_FILTER = gl.LINEAR`, `TEXTURE_MAG_FILTER = gl.LINEAR`, `TEXTURE_WRAP_S/T = gl.CLAMP_TO_EDGE`.
    4. Uploads live DOM pixels via `gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, element, { width, height })`.
  - `draw(screenX, screenY, cssWidth, cssHeight, viewportCssWidth, viewportCssHeight)`:
    - Draws the quad centered at `(screenX, screenY)` on top of the final framebuffer after post-processing.
  - Exposes `onContextLost()` / `onContextRestored(gl)` and `destroy()` hooks wired into `MapRenderer`.
- **Paint loop (`canvas.onpaint`):**
  - When `htmlInCanvas` is true, `MapViewport.svelte` attaches `canvas.onpaint = (event) => { ... }` and routes render requests (including animated shader `rAF`, tile arrivals, camera movement, and focus changes) through `canvas.requestPaint()`.
  - Inside `onpaint(event)`:
    1. If `store.focusedFeature` and `focusBadgeEl` exist, checks if `focusBadgeDirty || event.changedElements?.includes(focusBadgeEl)`. When dirty, invokes `renderer.syncHtmlFocusOverlay(focusBadgeEl)` (`captureElementImage` -> `texImage2D` -> `texElementSubImage2D`).
    2. Computes focused screen position `[sx, sy]` via `renderer.camera.lonLatToScreen(f.lon, f.lat)` and sets the focus overlay placement on `renderer`.
    3. Calls `renderer.renderFrame(performance.now())`.
    4. Syncs element geometry for `drawable` feature buttons:
       - For features whose projected `[sx, sy]` lies within the canvas viewport (with 64px margin), calls `canvas.updateElementGeometry(el, { canvasTransform: computeScreenSpaceCanvasTransform(sx, sy, el.offsetWidth || 24, el.offsetHeight || 24), preserveHitTestOrder: true })` and records `el` in a `WeakSet<HTMLElement>`.
       - For off-screen features that were previously registered in the `WeakSet`, calls `canvas.clearElementGeometry(el)` once and removes them from the `WeakSet`.
       - Also updates geometry for `focusBadgeEl` when visible, or clears it when hidden.
- **Fallback overlay positioning (`MapA11yFallbackOverlay.svelte`, lazy-loaded only when `!htmlInCanvas`):**
  - Renders an `inset: 0; position: absolute; pointer-events: none; overflow: hidden;` layer over `<canvas>` (`z-index: 10`, below the `z-index: 20/25` studio rails).
  - Keeps interactive realm/city/ward/landmark buttons in the DOM and findable via `Ctrl+F` (visually hidden with `opacity: 0; pointer-events: none` while unfocused so they never block map dragging or clutter SDF labels, and positioned at their projected `(sx, sy)` when focused).
  - Positions `focusBadgeEl` via CSS `transform: translate3d(sx, sy, 0) translate(-50%, -50%)` so the visual focus indicator looks identical to the WebGL HTML-in-Canvas path.
- **Pointer coexistence:**
  - `MapViewport.svelte` defers `canvasEl.setPointerCapture(e.pointerId)` until pointer movement exceeds 3px so clicking/tapping focused elements works cleanly while dragging anywhere pans the map smoothly.
  - Clicking empty map canvas (< 6px movement, target is `canvasEl`) calls `store.clearFocusedFeature()` alongside existing `centerAndBookmarkAt(lon, lat)`.

## 4. Error Handling & Edge Cases

- **Missing paint record:** `captureElementImage` throwing returns `false` and schedules `canvas.requestPaint()` for retry on the next paint event.
- **Guarded experimental calls:** `texElementSubImage2D`, `updateElementGeometry`, and `clearElementGeometry` are wrapped in `try/catch` with one-time console warning so rendering never breaks on partial or evolving implementations.
- **WebGL context loss/restore:** `HtmlOverlayPass` resets texture/VAO/program handles on loss, recompiles on restore, and marks the focus badge dirty for re-upload.
- **World transitions:** `preparePipelineTransition()` clears `focusedFeature`, `cityA11yCache`, `cityA11yInFlight`, and bumps `tileEpoch` (reused as epoch guard for `cityA11y` replies so stale worker messages are ignored).
- **Reduced motion:** CSS animations/transitions on `.map-focus-badge` are disabled under `@media (prefers-reduced-motion: reduce)`.

## 5. Verification & Testing Plan

1. **Renderer unit tests (Vitest):**
   - `packages/renderer/test/camera-cache-shader.test.ts`: Test `lonLatToScreen` round-trip and `centerAtInInsets` with asymmetric panel insets.
   - `packages/renderer/test/html-overlay-pass.test.ts`: Test mutable `RGBA8` `texImage2D` single allocation + resize-only reallocation, `texElementSubImage2D` `{ width, height }` invocation, `captureElementImage` throw -> `requestPaint()` retry, and context-restore handling.
2. **App unit tests (Vitest):**
   - `packages/app/test/map-a11y.test.ts`: Test realm/city grouping, tier & population sorting, unclaimed frontier handling, street-level ward/landmark attachment at `z >= 13.5`, accessible descriptions, `computeScreenSpaceCanvasTransform`, and `supportsHtmlInCanvas`.
3. **Playwright E2E tests (`packages/app/e2e/map-a11y.spec.ts`):**
   - **Fallback mode (standard Chromium):** Skip link reaches studio controls; realms and cities are present in the accessible tree; focusing a city centers it in the unobstructed viewport, updates `FeatureInspector`, and renders the focus badge at the city's screen coordinates; simulating Find-in-Page (`selectionchange` inside a city button) centers that city; pressing `Enter` zooms to street level and exposes wards/landmarks; keyboard `Arrow`/`+`/`-`/`0` pan and zoom the map.
   - **Native HTML-in-Canvas mode (`page.addInitScript` shim):** Verifies `<canvas content="drawable">` hosts the semantic DOM directly, `MapA11yFallbackOverlay` is never mounted/loaded, `onpaint` invokes `captureElementImage`, `texElementSubImage2D`, and `updateElementGeometry`, and focusing a city centers it on screen.
4. **Regression verification:** Run full Vitest suite and existing Playwright E2E specs (`app.spec.ts`, `city-tiles.spec.ts`, `persistence.spec.ts`).
