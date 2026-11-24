# HTML-in-Canvas Map Accessibility & Find-in-Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the WebGL2 fantasy world map accessible to screen readers, keyboard users, and browser Find-in-Page (`Ctrl+F`) using HTML-in-Canvas (`content="drawable"`, `onpaint`, `texElementSubImage2D`, `updateElementGeometry`) with a lazy-loaded CSS overlay fallback that is only imported when HTML-in-Canvas is unsupported, centering cities, realms, and street-level wards/landmarks in the unobstructed viewport on focus.

**Architecture:** `@fantasy-maps/renderer` gains `ViewportCamera.lonLatToScreen`/`centerAtInInsets` and a single-texture `HtmlOverlayPass` for compositing the focused `drawable` HTML badge via `texElementSubImage2D`. `@fantasy-maps/app` extends the worker protocol with realm geometry summaries (`polityGeo`) and on-demand street-level wards/landmarks (`requestCityA11y`), exposes a pure realm/city/ward/landmark accessibility model + store focus/keyboard APIs, and wires `MapViewport.svelte` to mount `MapA11yContent.svelte` inside `<canvas content="drawable">` when `'content' in HTMLCanvasElement.prototype` is true or dynamically import `MapA11yFallbackOverlay.svelte` otherwise.

**Tech Stack:** TypeScript 5.7, Svelte 5 (runes), WebGL2, HTML-in-Canvas API (`content="drawable"`, `drawable`, `onpaint`, `requestPaint`, `captureElementImage`, `texElementSubImage2D`, `updateElementGeometry`, `clearElementGeometry`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-24-html-in-canvas-map-accessibility-design.md`

## Global Constraints

- **HTML-in-Canvas feature detection:** Gate on `typeof HTMLCanvasElement !== 'undefined' && 'content' in HTMLCanvasElement.prototype`.
- **Lazy fallback only:** `MapA11yFallbackOverlay.svelte` MUST ONLY be dynamically imported (`import('./MapA11yFallbackOverlay.svelte')`) when `!supportsHtmlInCanvas()`. Never statically import it in `MapViewport.svelte`.
- **Mandatory HTML-in-Canvas WebGL rules:**
  - Set `content="drawable"` on `<canvas>` only when supported; add `drawable` to every element drawn or geometry-synced inside `<canvas>`.
  - Use `ResizeObserver` with `{ box: 'device-pixel-content-box' }` when supported, initialized once in `onMount` (never inside `onpaint`).
  - Render/upload inside `canvas.onpaint` triggered via `canvas.requestPaint()`; check `event.changedElements` before re-uploading.
  - Size texture from `canvas.captureElementImage(el)` (`Math.ceil`), close the handle, catch missing paint record by calling `canvas.requestPaint()`.
  - Pre-allocate mutable `gl.RGBA8` storage with `gl.texImage2D(..., null)` once and reallocate only on dimension change; set `TEXTURE_MIN_FILTER = gl.LINEAR`; upload with `gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el, { width, height })`.
  - Sync visible `drawable` element geometry with `canvas.updateElementGeometry(el, { canvasTransform, preserveHitTestOrder: true })` and clear off-screen ones once via `canvas.clearElementGeometry(el)`.
- **CSS unit constraints (`packages/app/test/css-units.test.ts`):**
  - Only `0.25rem` multiples (e.g., `0.25rem`, `0.5rem`, `0.75rem`, `1rem`), `%`, unitless `0`, or `<= 5px` strictly on `border*`, `outline*`, `box-shadow`.
  - Minimum `font-size` is `0.75rem`. No `em`, `vw`, `vh`, `ch`, or non-border `px` in any `<style>` or `style:` attribute.
  - Keep `html` `font-size: 100%` unchanged.
- **Material Symbols subset (`packages/app/test/icon-names.test.ts`):** Do not add new Material Symbols glyph names without updating `packages/app/index.html` via `node packages/app/scripts/icon-names.mjs`.
- **Dirty working tree safety:** The branch has unrelated modified files outside this feature; always stage and commit explicit file paths only (`git add <files> && git commit ... -- <files>`).
- **Renderer build before app tests:** After changing `packages/renderer/src/*`, run `pnpm --filter @fantasy-maps/renderer build` if any consumer resolves built dist files.

---

## File Structure Overview

- `packages/renderer/src/camera.ts` — Add `lonLatToScreen` and `centerAtInInsets`.
- `packages/renderer/src/html-overlay-pass.ts` — New WebGL2 screen-space textured quad pass for uploading & compositing a `drawable` HTML element via `captureElementImage` + `texImage2D` + `texElementSubImage2D`.
- `packages/renderer/src/map-renderer.ts` — Integrate `HtmlOverlayPass` into `MapRenderer` (`syncHtmlFocusOverlay`, `setHtmlFocusOverlayRect`, `clearHtmlFocusOverlay`, render at end of `renderFrame`, context loss/restore/destroy).
- `packages/renderer/src/index.ts` — Export `html-overlay-pass.js`.
- `packages/app/src/worker/protocol.ts` — Add `PolityGeoSummary`, `CityA11yWard`, `CityA11yLandmark`, `polityGeo` on `WorldSummary`, `requestCityA11y`, and `cityA11y` messages.
- `packages/app/src/lib/map-a11y/worker-helpers.ts` — Pure helpers `computePolityGeoSummaries` and `extractCityA11yDetails`.
- `packages/app/src/worker/world.worker.ts` — Populate `polityGeo` on `postGenerated` and handle `requestCityA11y`.
- `packages/app/src/lib/map-a11y/feature-detect.ts` — `supportsHtmlInCanvas()` and HTML-in-Canvas DOM/WebGL2 TypeScript types.
- `packages/app/src/lib/map-a11y/model.ts` — `MapA11yFeature` types, `buildRealmA11yGroups`, `computeScreenSpaceCanvasTransform`.
- `packages/app/src/lib/worldStore.svelte.ts` — Focus/activate/clear feature methods, street-level `cityA11y` cache & fetcher, keyboard pan/zoom/reset, live announcements, render scheduler hook.
- `packages/app/index.html` — Add `.visually-hidden` CSS utility (compliant with `css-units.test.ts`).
- `packages/app/src/lib/components/GeneratorPanel.svelte` — Add `id="studio-controls-start"` on the Atlas toggle button as skip link target.
- `packages/app/src/lib/components/MapA11yContent.svelte` — Shared semantic map DOM (skip link, realm/city/ward/landmark tree, focus indicator badge).
- `packages/app/src/lib/components/MapA11yFallbackOverlay.svelte` — Lazy-loaded CSS overlay fallback mounted only when `!supportsHtmlInCanvas()`.
- `packages/app/src/lib/components/MapViewport.svelte` — HTML-in-Canvas `<canvas content="drawable">` lifecycle (`ResizeObserver`, `onpaint`/`requestPaint`, geometry sync), lazy fallback loader, `selectionchange` Find-in-Page handler, keyboard pan/zoom, polite live region, deferred pointer capture.
- Tests:
  - `packages/renderer/test/camera-cache-shader.test.ts`
  - `packages/renderer/test/html-overlay-pass.test.ts`
  - `packages/app/test/map-a11y-worker.test.ts`
  - `packages/app/test/map-a11y.test.ts`
  - `packages/app/e2e/map-a11y.spec.ts`

---

### Task 1: Camera Screen Projection & Inset Centering (`@fantasy-maps/renderer`)

**Files:**
- Modify: `packages/renderer/src/camera.ts:50-130`
- Test: `packages/renderer/test/camera-cache-shader.test.ts:75-105`

**Interfaces:**
- Consumes: `ViewportCamera`, `ViewportInsets`, `clampLat`, `lonLatToMercatorNormalized`, `mercatorNormalizedToLonLat`.
- Produces:
  - `ViewportCamera.lonLatToScreen(lon: number, lat: number): [number, number]`
  - `ViewportCamera.centerAtInInsets(lon: number, lat: number, insets?: Partial<ViewportInsets>, zoom?: number): void`

- [ ] **Step 1: Write failing tests for `lonLatToScreen` and `centerAtInInsets`**

Add these two tests inside `describe('camera', ...)` in `packages/renderer/test/camera-cache-shader.test.ts` right after the `fitBoundsInInsets` test:

```ts
  it('lonLatToScreen is the exact inverse of screenToLonLat', () => {
    const cam = new ViewportCamera({ centerLon: 12.5, centerLat: 43.2, zoom: 11.4, widthPx: 1440, heightPx: 900 });
    const [lon, lat] = cam.screenToLonLat(912, 348);
    const [sx, sy] = cam.lonLatToScreen(lon, lat);
    expect(sx).toBeCloseTo(912, 4);
    expect(sy).toBeCloseTo(348, 4);
  });

  it('centring a location beside open panels puts that location in the middle of the free area', () => {
    const cam = new ViewportCamera({ centerLon: 0, centerLat: 20, zoom: 6, widthPx: 1440, heightPx: 900 });
    const insets: ViewportInsets = { top: 24, right: 356, bottom: 56, left: 380 };
    const targetLon = 14.25;
    const targetLat = 48.75;
    cam.centerAtInInsets(targetLon, targetLat, insets, 10);

    expect(cam.zoom).toBe(10);
    const [sx, sy] = cam.lonLatToScreen(targetLon, targetLat);
    const freeCentreX = insets.left + (1440 - insets.left - insets.right) * 0.5;
    const freeCentreY = insets.top + (900 - insets.top - insets.bottom) * 0.5;
    expect(sx).toBeCloseTo(freeCentreX, 3);
    expect(sy).toBeCloseTo(freeCentreY, 3);
  });
```

- [ ] **Step 2: Run camera test to verify it fails**

Run: `npx vitest run packages/renderer/test/camera-cache-shader.test.ts`
Expected: FAIL (`cam.lonLatToScreen is not a function` and `cam.centerAtInInsets is not a function`).

- [ ] **Step 3: Implement `centerAtInInsets` and `lonLatToScreen` in `packages/renderer/src/camera.ts`**

Add `centerAtInInsets` directly after `centerAt` (around line 57), and `lonLatToScreen` directly after `screenToLonLat` (around line 130):

```ts
  centerAtInInsets(
    lon: number,
    lat: number,
    insets: Partial<ViewportInsets> = {},
    zoom?: number,
  ): void {
    if (zoom !== undefined && Number.isFinite(zoom)) {
      this.zoom = Math.max(1, Math.min(20, zoom));
    }
    const top = Math.max(0, insets.top ?? 0);
    const right = Math.max(0, insets.right ?? 0);
    const bottom = Math.max(0, insets.bottom ?? 0);
    const left = Math.max(0, insets.left ?? 0);
    const safeLon = Math.max(-180, Math.min(180, lon));
    const safeLat = clampLat(lat);
    const [targetNx, targetNy] = lonLatToMercatorNormalized(safeLon, safeLat);
    const worldPx = this.worldPixels();
    const centerNx = Math.min(1, Math.max(0, targetNx - ((left - right) * 0.5) / worldPx));
    const centerNy = Math.min(
      1 - 1e-7,
      Math.max(1e-7, targetNy - ((top - bottom) * 0.5) / worldPx),
    );
    const [centerLon, centerLat] = mercatorNormalizedToLonLat(centerNx, centerNy);
    this.centerLon = Math.max(-180, Math.min(180, centerLon));
    this.centerLat = clampLat(centerLat);
  }
```

And after `screenToLonLat`:

```ts
  lonLatToScreen(lon: number, lat: number): [number, number] {
    const wp = this.worldPixels();
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const [nx, ny] = lonLatToMercatorNormalized(lon, clampLat(lat));
    return [(nx - cx) * wp + this.widthPx * 0.5, (ny - cy) * wp + this.heightPx * 0.5];
  }
```

- [ ] **Step 4: Run camera tests to verify they pass**

Run: `npx vitest run packages/renderer/test/camera-cache-shader.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add packages/renderer/src/camera.ts packages/renderer/test/camera-cache-shader.test.ts
git commit -m "feat(renderer): add camera lonLatToScreen and centerAtInInsets" -- packages/renderer/src/camera.ts packages/renderer/test/camera-cache-shader.test.ts
```

---

### Task 2: WebGL2 HTML-in-Canvas Focus Overlay Pass (`@fantasy-maps/renderer`)

**Files:**
- Create: `packages/renderer/src/html-overlay-pass.ts`
- Modify: `packages/renderer/src/map-renderer.ts`
- Modify: `packages/renderer/src/index.ts`
- Test: `packages/renderer/test/html-overlay-pass.test.ts`

**Interfaces:**
- Consumes: `WebGL2RenderingContext`, `HTMLCanvasElement`, `compileGuardedProgram`.
- Produces:
  - `export interface HtmlOverlayPlacement { screenX: number; screenY: number; cssWidth: number; cssHeight: number }`
  - `export class HtmlOverlayPass` with `syncElement(canvas: HTMLCanvasElement, element: HTMLElement): boolean`, `draw(placement: HtmlOverlayPlacement, viewportCssWidth: number, viewportCssHeight: number): void`, `hasTexture(): boolean`, `onContextLost(): void`, `onContextRestored(gl: WebGL2RenderingContext): void`, `destroy(): void`
  - `MapRenderer.syncHtmlFocusOverlay(element: HTMLElement): boolean`
  - `MapRenderer.setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void`

- [ ] **Step 1: Write failing unit tests in `packages/renderer/test/html-overlay-pass.test.ts`**

Create `packages/renderer/test/html-overlay-pass.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { HtmlOverlayPass } from '../src/html-overlay-pass.js';

function createOverlayGlMock() {
  const texImage2D = vi.fn();
  const texElementSubImage2D = vi.fn();
  const texParameteri = vi.fn();
  const drawArrays = vi.fn();
  const deleteTexture = vi.fn();
  const deleteProgram = vi.fn();
  const deleteVertexArray = vi.fn();
  const deleteBuffer = vi.fn();

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    FRAMEBUFFER: 0x8d40,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram,
    useProgram: () => {},
    getUniformLocation: () => ({}),
    uniform1i: () => {},
    uniform2f: () => {},
    uniform4f: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray,
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({ id: 'tex' }),
    bindTexture: () => {},
    activeTexture: () => {},
    texImage2D,
    texElementSubImage2D,
    texParameteri,
    deleteTexture,
    bindFramebuffer: () => {},
    enable: () => {},
    blendFunc: () => {},
    drawArrays,
  };

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    texImage2D,
    texElementSubImage2D,
    texParameteri,
    drawArrays,
    deleteTexture,
    deleteProgram,
    deleteVertexArray,
    deleteBuffer,
  };
}

function createFakeHtmlCanvas(dims: { width: number; height: number } | Error) {
  const requestPaint = vi.fn();
  const close = vi.fn();
  const captureElementImage = vi.fn(() => {
    if (dims instanceof Error) throw dims;
    return { width: dims.width, height: dims.height, close };
  });
  return {
    canvas: { requestPaint, captureElementImage } as unknown as HTMLCanvasElement,
    requestPaint,
    captureElementImage,
    close,
  };
}

describe('HtmlOverlayPass', () => {
  it('allocates mutable RGBA8 texture once and skips reallocation when element size is unchanged', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const fake = createFakeHtmlCanvas({ width: 120.4, height: 47.1 });
    const el = {} as HTMLElement;

    expect(pass.syncElement(fake.canvas, el)).toBe(true);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(mock.texImage2D).toHaveBeenCalledTimes(1);
    expect(mock.texImage2D).toHaveBeenCalledWith(
      mock.gl.TEXTURE_2D,
      0,
      mock.gl.RGBA8,
      121,
      48,
      0,
      mock.gl.RGBA,
      mock.gl.UNSIGNED_BYTE,
      null,
    );
    expect(mock.texParameteri).toHaveBeenCalledWith(
      mock.gl.TEXTURE_2D,
      mock.gl.TEXTURE_MIN_FILTER,
      mock.gl.LINEAR,
    );
    expect(mock.texElementSubImage2D).toHaveBeenCalledWith(
      mock.gl.TEXTURE_2D,
      0,
      0,
      0,
      el,
      { width: 121, height: 48 },
    );

    // Second upload at same rounded dimensions does NOT reallocate texImage2D
    expect(pass.syncElement(fake.canvas, el)).toBe(true);
    expect(mock.texImage2D).toHaveBeenCalledTimes(1);
    expect(mock.texElementSubImage2D).toHaveBeenCalledTimes(2);
  });

  it('reallocates mutable texture when element dimensions change', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const el = {} as HTMLElement;

    const first = createFakeHtmlCanvas({ width: 100, height: 40 });
    expect(pass.syncElement(first.canvas, el)).toBe(true);
    expect(mock.texImage2D).toHaveBeenCalledTimes(1);

    const resized = createFakeHtmlCanvas({ width: 160, height: 48 });
    expect(pass.syncElement(resized.canvas, el)).toBe(true);
    expect(mock.texImage2D).toHaveBeenCalledTimes(2);
    expect(mock.texElementSubImage2D).toHaveBeenLastCalledWith(
      mock.gl.TEXTURE_2D,
      0,
      0,
      0,
      el,
      { width: 160, height: 48 },
    );
  });

  it('requests a paint and returns false when captureElementImage throws (no paint record yet)', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const fake = createFakeHtmlCanvas(new DOMException('No paint record', 'InvalidStateError'));

    expect(pass.syncElement(fake.canvas, {} as HTMLElement)).toBe(false);
    expect(fake.requestPaint).toHaveBeenCalledTimes(1);
    expect(mock.texImage2D).not.toHaveBeenCalled();
    expect(pass.hasTexture()).toBe(false);
  });

  it('draws a screen-space quad once a texture is uploaded and recovers cleanly after context restore', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const fake = createFakeHtmlCanvas({ width: 140, height: 44 });
    const el = {} as HTMLElement;

    pass.draw({ screenX: 400, screenY: 300, cssWidth: 70, cssHeight: 22 }, 800, 600);
    expect(mock.drawArrays).not.toHaveBeenCalled();

    pass.syncElement(fake.canvas, el);
    pass.draw({ screenX: 400, screenY: 300, cssWidth: 70, cssHeight: 22 }, 800, 600);
    expect(mock.drawArrays).toHaveBeenCalledTimes(1);

    pass.onContextLost();
    expect(pass.hasTexture()).toBe(false);

    const restoredMock = createOverlayGlMock();
    pass.onContextRestored(restoredMock.gl);
    expect(pass.syncElement(fake.canvas, el)).toBe(true);
    expect(restoredMock.texImage2D).toHaveBeenCalledTimes(1);
    pass.destroy();
    expect(restoredMock.deleteTexture).toHaveBeenCalledTimes(1);
    expect(restoredMock.deleteProgram).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/renderer/test/html-overlay-pass.test.ts`
Expected: FAIL (cannot resolve `../src/html-overlay-pass.js`).

- [ ] **Step 3: Implement `packages/renderer/src/html-overlay-pass.ts` and integrate into `MapRenderer`**

Create `packages/renderer/src/html-overlay-pass.ts`:

```ts
import { compileGuardedProgram } from './shader-compiler.js';

export interface HtmlOverlayPlacement {
  screenX: number;
  screenY: number;
  cssWidth: number;
  cssHeight: number;
}

interface CanvasElementImageLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

interface HtmlInCanvasLike extends HTMLCanvasElement {
  requestPaint?: () => void;
  captureElementImage?: (element: Element) => CanvasElementImageLike;
}

interface WebGL2HtmlInCanvasLike extends WebGL2RenderingContext {
  texElementSubImage2D?: (
    target: GLenum,
    level: GLint,
    xoffset: GLint,
    yoffset: GLint,
    element: Element,
    options?: { width?: number; height?: number },
  ) => void;
}

const OVERLAY_VERT_GLSL = `#version 300 es
layout(location = 0) in vec2 a_uv;
uniform vec4 u_rectNdc;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_uv.x, 1.0 - a_uv.y);
  vec2 ndc = mix(u_rectNdc.xy, u_rectNdc.zw, a_uv);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const OVERLAY_FRAG_GLSL = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_htmlTex;
out vec4 outColor;
void main() {
  outColor = texture(u_htmlTex, v_uv);
}
`;

export class HtmlOverlayPass {
  private gl: WebGL2HtmlInCanvasLike;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private texWidth = 0;
  private texHeight = 0;
  private uploaded = false;
  private warnedUploadError = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl as WebGL2HtmlInCanvasLike;
    this.initGpuResources();
  }

  private initGpuResources(): void {
    const { gl } = this;
    const compiled = compileGuardedProgram(
      gl,
      'html-overlay-pass',
      OVERLAY_VERT_GLSL,
      OVERLAY_FRAG_GLSL,
      OVERLAY_VERT_GLSL,
      OVERLAY_FRAG_GLSL,
    );
    this.program = compiled.program;

    const quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
  }

  hasTexture(): boolean {
    return this.uploaded && this.texture !== null && this.texWidth > 0 && this.texHeight > 0;
  }

  syncElement(canvas: HTMLCanvasElement, element: HTMLElement): boolean {
    const htmlCanvas = canvas as HtmlInCanvasLike;
    const { gl } = this;
    if (
      typeof htmlCanvas.captureElementImage !== 'function' ||
      typeof gl.texElementSubImage2D !== 'function'
    ) {
      return false;
    }

    let elementImage: CanvasElementImageLike;
    try {
      elementImage = htmlCanvas.captureElementImage(element);
    } catch {
      htmlCanvas.requestPaint?.();
      return false;
    }

    const width = Math.ceil(elementImage.width);
    const height = Math.ceil(elementImage.height);
    elementImage.close();

    if (width <= 0 || height <= 0) {
      return false;
    }

    if (!this.texture) {
      this.texture = gl.createTexture();
    }
    if (!this.texture) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.texWidth !== width || this.texHeight !== height) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        width,
        height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.texWidth = width;
      this.texHeight = height;
    }

    try {
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, element, { width, height });
      this.uploaded = true;
      return true;
    } catch (err) {
      if (!this.warnedUploadError) {
        this.warnedUploadError = true;
        console.warn('[HtmlOverlayPass] texElementSubImage2D copy failed:', err);
      }
      return false;
    }
  }

  draw(
    placement: HtmlOverlayPlacement,
    viewportCssWidth: number,
    viewportCssHeight: number,
  ): void {
    if (!this.hasTexture() || !this.program || !this.vao) return;
    if (
      viewportCssWidth <= 0 ||
      viewportCssHeight <= 0 ||
      placement.cssWidth <= 0 ||
      placement.cssHeight <= 0
    ) {
      return;
    }

    const { gl } = this;
    const x0 = ((placement.screenX - placement.cssWidth * 0.5) / viewportCssWidth) * 2 - 1;
    const x1 = ((placement.screenX + placement.cssWidth * 0.5) / viewportCssWidth) * 2 - 1;
    // Screen Y grows downward; NDC Y grows upward.
    const yBottom = 1 - ((placement.screenY + placement.cssHeight * 0.5) / viewportCssHeight) * 2;
    const yTop = 1 - ((placement.screenY - placement.cssHeight * 0.5) / viewportCssHeight) * 2;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform4f(gl.getUniformLocation(this.program, 'u_rectNdc'), x0, yBottom, x1, yTop);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_htmlTex'), 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  onContextLost(): void {
    this.program = null;
    this.vao = null;
    this.vbo = null;
    this.texture = null;
    this.texWidth = 0;
    this.texHeight = 0;
    this.uploaded = false;
  }

  onContextRestored(gl: WebGL2RenderingContext): void {
    this.gl = gl as WebGL2HtmlInCanvasLike;
    this.texWidth = 0;
    this.texHeight = 0;
    this.uploaded = false;
    this.initGpuResources();
  }

  destroy(): void {
    const { gl } = this;
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.program) gl.deleteProgram(this.program);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    this.onContextLost();
  }
}
```

Now wire `HtmlOverlayPass` into `packages/renderer/src/map-renderer.ts`:
- Import `HtmlOverlayPass, type HtmlOverlayPlacement` from `./html-overlay-pass.js`.
- Add fields:
  - `private htmlOverlayPass: HtmlOverlayPass | null = null;`
  - `private htmlFocusPlacement: HtmlOverlayPlacement | null = null;`
- In `onContextLost`: call `this.htmlOverlayPass?.onContextLost();`.
- In `onContextRestored`: after `this.initSharedGpuResources()`, call `this.htmlOverlayPass?.onContextRestored(this.gl);`.
- Add public methods:
  ```ts
  syncHtmlFocusOverlay(element: HTMLElement): boolean {
    if (this.contextLost) return false;
    if (!this.htmlOverlayPass) {
      this.htmlOverlayPass = new HtmlOverlayPass(this.gl);
    }
    return this.htmlOverlayPass.syncElement(this.canvas, element);
  }

  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void {
    this.htmlFocusPlacement = placement;
  }
  ```
- At the end of `renderFrame(nowMs)` (after the post-processing loop):
  ```ts
    if (this.htmlFocusPlacement && this.htmlOverlayPass?.hasTexture()) {
      gl.viewport(0, 0, width, height);
      this.htmlOverlayPass.draw(
        this.htmlFocusPlacement,
        this.camera.widthPx,
        this.camera.heightPx,
      );
    }
  ```
- In `destroy()`: call `this.htmlOverlayPass?.destroy(); this.htmlOverlayPass = null;`.
- In `packages/renderer/src/index.ts`: add `export * from './html-overlay-pass.js';`.

- [ ] **Step 4: Run renderer tests and build `@fantasy-maps/renderer`**

Run: `npx vitest run packages/renderer/test/ && pnpm --filter @fantasy-maps/renderer build`
Expected: All renderer tests PASS and build exits 0.

- [ ] **Step 5: Commit Task 2**

```bash
git add packages/renderer/src/html-overlay-pass.ts packages/renderer/src/map-renderer.ts packages/renderer/src/index.ts packages/renderer/test/html-overlay-pass.test.ts
git commit -m "feat(renderer): add WebGL2 HtmlOverlayPass using texElementSubImage2D" -- packages/renderer/src/html-overlay-pass.ts packages/renderer/src/map-renderer.ts packages/renderer/src/index.ts packages/renderer/test/html-overlay-pass.test.ts
```

---

### Task 3: Worker Realm Geometry Summary & Street-Level A11y Details (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/src/worker/protocol.ts`
- Create: `packages/app/src/lib/map-a11y/worker-helpers.ts`
- Modify: `packages/app/src/worker/world.worker.ts`
- Test: `packages/app/test/map-a11y-worker.test.ts`

**Interfaces:**
- Consumes: `WorldState`, `Settlement`, `RealizedSettlementGeometry`, `GeoBounds`, `localMetersToLonLat` from `@fantasy-maps/core`.
- Produces:
  - In `packages/app/src/worker/protocol.ts`:
    - `PolityGeoSummary = { anchorLon: number; anchorLat: number; bounds: GeoBounds }`
    - `CityA11yWard = { id: string; name: string; landUse: WardLandUse; lon: number; lat: number }`
    - `CityA11yLandmark = { institutionId: string; localizedLabel: string; kind: InstitutionKind; scale: InstitutionScale; lon: number; lat: number }`
    - `WorldSummary.polityGeo: Record<number, PolityGeoSummary>`
    - `WorkerRequest` union member `{ type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number }`
    - `WorkerResponse` union member `{ type: 'cityA11y'; requestId: number; epoch: number; settlementId: number; wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }`
  - In `packages/app/src/lib/map-a11y/worker-helpers.ts`:
    - `computePolityGeoSummaries(state: WorldState): Record<number, PolityGeoSummary>`
    - `extractCityA11yDetails(settlement: Settlement, geom: RealizedSettlementGeometry, planetRadiusMeters: number): { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }`

- [ ] **Step 1: Write failing unit tests in `packages/app/test/map-a11y-worker.test.ts`**

Create `packages/app/test/map-a11y-worker.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_METERS,
  localMetersToLonLat,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  computePolityGeoSummaries,
  extractCityA11yDetails,
} from '../src/lib/map-a11y/worker-helpers.js';

describe('map-a11y worker helpers', () => {
  it('computes polity geographic bounds and anchor from land cells with capital fallback', () => {
    const state = {
      meta: { bounds: { minLon: -10, minLat: 30, maxLon: 10, maxLat: 50 } },
      polities: [
        { id: 1, name: 'Valtoria', capitalSettlementId: 101 },
        { id: 2, name: 'Isles', capitalSettlementId: 102 },
      ],
      settlements: [
        { id: 101, name: 'Valenhold', lon: 2, lat: 41 },
        { id: 102, name: 'Saltport', lon: -5, lat: 36 },
      ],
      cells: {
        count: 4,
        lon: new Float32Array([0, 4, 2, 8]),
        lat: new Float32Array([40, 44, 42, 48]),
        elevationMeters: new Float32Array([100, 120, 150, -50]),
        polityId: new Int32Array([1, 1, 1, 1]),
      },
    } as unknown as WorldState;

    const geo = computePolityGeoSummaries(state);
    expect(geo[1]).toBeDefined();
    expect(geo[1]!.bounds).toEqual({ minLon: 0, minLat: 40, maxLon: 4, maxLat: 44 });
    expect(geo[1]!.anchorLon).toBeCloseTo(2, 4);
    expect(geo[1]!.anchorLat).toBeCloseTo(42, 4);

    // Polity 2 has no land cells in mock -> falls back to capital coordinates
    expect(geo[2]).toBeDefined();
    expect(geo[2]!.anchorLon).toBe(-5);
    expect(geo[2]!.anchorLat).toBe(36);
    expect(geo[2]!.bounds.minLon).toBeLessThan(-5);
    expect(geo[2]!.bounds.maxLon).toBeGreaterThan(-5);
  });

  it('extracts street-level wards and landmarks with geographic coordinates', () => {
    const settlement = {
      id: 7,
      name: 'Highbridge',
      lon: 10.0,
      lat: 45.0,
    } as unknown as Settlement;

    const geom = {
      wards: [
        {
          wardId: 'w-1',
          name: 'Market Quarter',
          landUse: 'commercial',
          centroid: [250, -120] as [number, number],
        },
      ],
      landmarks: [
        {
          id: 1,
          institutionId: 'inst-1',
          wardId: 'w-1',
          kind: 'palace',
          localizedLabel: 'Sun Palace',
          scale: 'monumental',
          centroid: [-180, 300] as [number, number],
        },
      ],
    } as unknown as RealizedSettlementGeometry;

    const details = extractCityA11yDetails(settlement, geom, EARTH_RADIUS_METERS);
    expect(details.wards).toHaveLength(1);
    expect(details.wards[0]!.name).toBe('Market Quarter');
    const [expectedWardLon, expectedWardLat] = localMetersToLonLat(
      10,
      45,
      250,
      -120,
      EARTH_RADIUS_METERS,
    );
    expect(details.wards[0]!.lon).toBeCloseTo(expectedWardLon, 6);
    expect(details.wards[0]!.lat).toBeCloseTo(expectedWardLat, 6);

    expect(details.landmarks).toHaveLength(1);
    expect(details.landmarks[0]!.localizedLabel).toBe('Sun Palace');
    const [expectedLmLon, expectedLmLat] = localMetersToLonLat(
      10,
      45,
      -180,
      300,
      EARTH_RADIUS_METERS,
    );
    expect(details.landmarks[0]!.lon).toBeCloseTo(expectedLmLon, 6);
    expect(details.landmarks[0]!.lat).toBeCloseTo(expectedLmLat, 6);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/app/test/map-a11y-worker.test.ts`
Expected: FAIL (cannot resolve `worker-helpers.js`).

- [ ] **Step 3: Update `protocol.ts`, create `worker-helpers.ts`, and wire `world.worker.ts`**

Update `packages/app/src/worker/protocol.ts`:
- Import `GeoBounds`, `InstitutionKind`, `InstitutionScale`, `WardLandUse` from `@fantasy-maps/core`.
- Export:
  ```ts
  export interface PolityGeoSummary {
    anchorLon: number;
    anchorLat: number;
    bounds: GeoBounds;
  }

  export interface CityA11yWard {
    id: string;
    name: string;
    landUse: WardLandUse;
    lon: number;
    lat: number;
  }

  export interface CityA11yLandmark {
    institutionId: string;
    localizedLabel: string;
    kind: InstitutionKind;
    scale: InstitutionScale;
    lon: number;
    lat: number;
  }
  ```
- Add `{ type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number }` to `WorkerRequest`.
- Add `polityGeo: Record<number, PolityGeoSummary>;` to `WorldSummary`.
- Add `{ type: 'cityA11y'; requestId: number; epoch: number; settlementId: number; wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }` to `WorkerResponse`.

Create `packages/app/src/lib/map-a11y/worker-helpers.ts`:

```ts
import {
  localMetersToLonLat,
  type GeoBounds,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import type {
  CityA11yLandmark,
  CityA11yWard,
  PolityGeoSummary,
} from '../../worker/protocol.js';

export function computePolityGeoSummaries(state: WorldState): Record<number, PolityGeoSummary> {
  const accum = new Map<
    number,
    {
      minLon: number;
      minLat: number;
      maxLon: number;
      maxLat: number;
      sumLon: number;
      sumLat: number;
      count: number;
    }
  >();

  const { cells } = state;
  for (let i = 0; i < cells.count; i++) {
    if (cells.elevationMeters[i]! < 0) continue;
    const pid = cells.polityId[i]!;
    if (pid <= 0) continue;
    const lon = cells.lon[i]!;
    const lat = cells.lat[i]!;
    let entry = accum.get(pid);
    if (!entry) {
      entry = {
        minLon: lon,
        minLat: lat,
        maxLon: lon,
        maxLat: lat,
        sumLon: lon,
        sumLat: lat,
        count: 1,
      };
      accum.set(pid, entry);
    } else {
      if (lon < entry.minLon) entry.minLon = lon;
      if (lon > entry.maxLon) entry.maxLon = lon;
      if (lat < entry.minLat) entry.minLat = lat;
      if (lat > entry.maxLat) entry.maxLat = lat;
      entry.sumLon += lon;
      entry.sumLat += lat;
      entry.count++;
    }
  }

  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  const result: Record<number, PolityGeoSummary> = {};

  for (const polity of state.polities) {
    const entry = accum.get(polity.id);
    if (entry && entry.count > 0) {
      const bounds: GeoBounds = {
        minLon: entry.minLon,
        minLat: entry.minLat,
        maxLon: entry.maxLon,
        maxLat: entry.maxLat,
      };
      result[polity.id] = {
        anchorLon: entry.sumLon / entry.count,
        anchorLat: entry.sumLat / entry.count,
        bounds,
      };
    } else {
      const cap = settlementById.get(polity.capitalSettlementId);
      const anchorLon = cap ? cap.lon : (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
      const anchorLat = cap ? cap.lat : (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
      const pad = 0.5;
      result[polity.id] = {
        anchorLon,
        anchorLat,
        bounds: {
          minLon: anchorLon - pad,
          minLat: anchorLat - pad,
          maxLon: anchorLon + pad,
          maxLat: anchorLat + pad,
        },
      };
    }
  }

  return result;
}

export function extractCityA11yDetails(
  settlement: Settlement,
  geom: RealizedSettlementGeometry,
  planetRadiusMeters: number,
): { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] } {
  const wards: CityA11yWard[] = geom.wards.map((w) => {
    const [lon, lat] = localMetersToLonLat(
      settlement.lon,
      settlement.lat,
      w.centroid[0],
      w.centroid[1],
      planetRadiusMeters,
    );
    return {
      id: w.wardId,
      name: w.name,
      landUse: w.landUse,
      lon,
      lat,
    };
  });

  const landmarks: CityA11yLandmark[] = geom.landmarks.map((lm) => {
    const [lon, lat] = localMetersToLonLat(
      settlement.lon,
      settlement.lat,
      lm.centroid[0],
      lm.centroid[1],
      planetRadiusMeters,
    );
    return {
      institutionId: lm.institutionId,
      localizedLabel: lm.localizedLabel,
      kind: lm.kind,
      scale: lm.scale,
      lon,
      lat,
    };
  });

  return { wards, landmarks };
}
```

Update `packages/app/src/worker/world.worker.ts`:
- Import `computePolityGeoSummaries, extractCityA11yDetails` from `../lib/map-a11y/worker-helpers.js`.
- In `postGenerated`, include `polityGeo: computePolityGeoSummaries(state)` inside `summary`.
- In `self.onmessage`, handle `msg.type === 'requestCityA11y'`:
  ```ts
    if (msg.type === 'requestCityA11y') {
      if (!currentState || msg.epoch < minActiveEpoch) return;
      const settlement = currentState.settlements.find((s) => s.id === msg.settlementId);
      if (!settlement) return;
      const geom = resolveSettlementGeometry(currentState, settlement);
      const { wards, landmarks } = extractCityA11yDetails(
        settlement,
        geom,
        currentState.meta.planetRadiusMeters,
      );
      const response: WorkerResponse = {
        type: 'cityA11y',
        requestId: msg.requestId,
        epoch: msg.epoch,
        settlementId: msg.settlementId,
        wards,
        landmarks,
      };
      self.postMessage(response);
      return;
    }
  ```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/app/test/map-a11y-worker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add packages/app/src/worker/protocol.ts packages/app/src/lib/map-a11y/worker-helpers.ts packages/app/src/worker/world.worker.ts packages/app/test/map-a11y-worker.test.ts
git commit -m "feat(app): expose polity bounds and on-demand city street-level a11y data from worker" -- packages/app/src/worker/protocol.ts packages/app/src/lib/map-a11y/worker-helpers.ts packages/app/src/worker/world.worker.ts packages/app/test/map-a11y-worker.test.ts
```

---

### Task 4: Feature Detection, Pure A11y Model, & Store Focus/Keyboard APIs (`@fantasy-maps/app`)

**Files:**
- Create: `packages/app/src/lib/map-a11y/feature-detect.ts`
- Create: `packages/app/src/lib/map-a11y/model.ts`
- Modify: `packages/app/src/lib/worldStore.svelte.ts`
- Test: `packages/app/test/map-a11y.test.ts`

**Interfaces:**
- Consumes: `WorldSummary`, `CityA11yWard`, `CityA11yLandmark`, `formatSlugLabel`, `ViewportCamera.centerAtInInsets`, `ViewportCamera.lonLatToScreen`.
- Produces:
  - `supportsHtmlInCanvas(): boolean` and `HtmlInCanvasElement` / `CanvasPaintEvent` types in `feature-detect.ts`
  - `MapA11yFeature`, `RealmA11yGroup`, `CityA11yNode`, `STREET_A11Y_MIN_ZOOM = 13.5`, `buildRealmA11yGroups`, `indexA11yFeatures`, `computeScreenSpaceCanvasTransform` in `model.ts`
  - On `WorldStudioStore`:
    - `focusedFeature`, `liveAnnouncement`, `cityA11yVersion`, `getCityA11y(settlementId)`
    - `setRenderScheduler(fn: (() => void) | null)`
    - `focusMapFeature(feature: MapA11yFeature, options?: { announce?: boolean }): void`
    - `activateMapFeature(feature: MapA11yFeature): void`
    - `clearFocusedFeature(): void`
    - `ensureCityA11y(settlementId: number): void`
    - `ensureVisibleCityA11y(): void`
    - `panByKeyboard(dxPx: number, dyPx: number, directionLabel: string): void`
    - `zoomByKeyboard(deltaZoom: number): void`
    - `resetViewByKeyboard(): void`

- [ ] **Step 1: Write failing unit tests in `packages/app/test/map-a11y.test.ts`**

Create `packages/app/test/map-a11y.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import type { CityA11yLandmark, CityA11yWard, WorldSummary } from '../src/worker/protocol.js';
import { supportsHtmlInCanvas } from '../src/lib/map-a11y/feature-detect.js';
import {
  buildRealmA11yGroups,
  computeScreenSpaceCanvasTransform,
  indexA11yFeatures,
  STREET_A11Y_MIN_ZOOM,
} from '../src/lib/map-a11y/model.js';

function makeSummary(): WorldSummary {
  return {
    meta: {
      bounds: { minLon: -20, minLat: 20, maxLon: 20, maxLat: 60 },
      planetRadiusMeters: 6_371_000,
    },
    polities: [
      { id: 1, name: 'Northmark', colorHex: '#446688', capitalSettlementId: 10 },
      { id: 2, name: 'Sunreach', colorHex: '#aa8844', capitalSettlementId: 20 },
    ],
    polityGeo: {
      1: { anchorLon: -5, anchorLat: 50, bounds: { minLon: -10, minLat: 45, maxLon: 0, maxLat: 55 } },
      2: { anchorLon: 8, anchorLat: 35, bounds: { minLon: 2, minLat: 30, maxLon: 14, maxLat: 40 } },
    },
    cultures: [],
    settlements: [
      { id: 11, name: 'Pinewatch', polityId: 1, administrativeTier: 'municipal', population: 3200, lon: -6, lat: 49 },
      { id: 10, name: 'Frosthold', polityId: 1, administrativeTier: 'capital', population: 18000, lon: -4, lat: 51 },
      { id: 20, name: 'Solara', polityId: 2, administrativeTier: 'capital', population: 42000, lon: 8, lat: 35 },
      { id: 30, name: 'Driftwood', polityId: null, administrativeTier: 'none', population: 900, lon: -15, lat: 25 },
    ],
    riverCount: 4,
    routeCount: 3,
    glyphAtlas: { width: 1, height: 1, alphaTexels: new Uint8Array(1), glyphs: {} },
  } as unknown as WorldSummary;
}

describe('supportsHtmlInCanvas', () => {
  it('returns false in Node where HTMLCanvasElement is undefined', () => {
    expect(supportsHtmlInCanvas()).toBe(false);
  });
});

describe('buildRealmA11yGroups', () => {
  it('groups settlements under realms sorted by total population, with capitals first and unclaimed trailing', () => {
    const groups = buildRealmA11yGroups(makeSummary(), new Map(), 5);
    expect(groups.map((g) => g.label)).toEqual(['Sunreach', 'Northmark', 'Unclaimed Frontier']);

    expect(groups[0]!.realm?.kind).toBe('realm');
    expect(groups[0]!.cities.map((c) => c.feature.name)).toEqual(['Solara']);
    expect(groups[1]!.cities.map((c) => c.feature.name)).toEqual(['Frosthold', 'Pinewatch']);
    expect(groups[2]!.realm).toBeNull();
    expect(groups[2]!.cities.map((c) => c.feature.name)).toEqual(['Driftwood']);

    expect(groups[0]!.cities[0]!.feature.description).toContain('Capital');
    expect(groups[0]!.cities[0]!.feature.description).toContain('Sunreach');
    expect(groups[0]!.cities[0]!.feature.description).toContain('42,000');
  });

  it('attaches street-level wards and landmarks only at z >= STREET_A11Y_MIN_ZOOM', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [{ id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01 }],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Grand Lighthouse',
              kind: 'harbor',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);

    const macro = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM - 0.1);
    expect(macro[0]!.cities[0]!.wards).toEqual([]);
    expect(macro[0]!.cities[0]!.landmarks).toEqual([]);

    const street = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM);
    expect(street[0]!.cities[0]!.wards.map((w) => w.name)).toEqual(['Harbor Ward']);
    expect(street[0]!.cities[0]!.landmarks.map((l) => l.name)).toEqual(['Grand Lighthouse']);

    const byId = indexA11yFeatures(street);
    expect(byId.get(street[0]!.cities[0]!.wards[0]!.id)?.kind).toBe('ward');
    expect(byId.get(street[0]!.cities[0]!.landmarks[0]!.id)?.kind).toBe('landmark');
  });
});

describe('computeScreenSpaceCanvasTransform', () => {
  it('returns translation coordinates centering the element border box on (screenX, screenY)', () => {
    const t = computeScreenSpaceCanvasTransform(400, 300, 80, 30);
    expect(t.tx).toBe(360);
    expect(t.ty).toBe(285);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run packages/app/test/map-a11y.test.ts`
Expected: FAIL (cannot resolve `feature-detect.js` / `model.js`).

- [ ] **Step 3: Create `feature-detect.ts` and `model.ts`**

Create `packages/app/src/lib/map-a11y/feature-detect.ts`:

```ts
export interface CanvasElementImageLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface CanvasPaintEventLike extends Event {
  readonly changedElements?: readonly Element[];
}

export interface UpdateElementGeometryOptions {
  canvasTransform?: DOMMatrix;
  preserveHitTestOrder?: boolean;
}

export interface HtmlInCanvasElement extends HTMLCanvasElement {
  content?: string;
  onpaint?: ((event: CanvasPaintEventLike) => void) | null;
  requestPaint?: () => void;
  captureElementImage?: (element: Element) => CanvasElementImageLike;
  updateElementGeometry?: (element: Element, options?: UpdateElementGeometryOptions) => void;
  clearElementGeometry?: (element: Element) => void;
}

export function supportsHtmlInCanvas(): boolean {
  return (
    typeof HTMLCanvasElement !== 'undefined' &&
    'content' in HTMLCanvasElement.prototype
  );
}
```

Create `packages/app/src/lib/map-a11y/model.ts`:

```ts
import type { AdministrativeTier, GeoBounds } from '@fantasy-maps/core';
import type { CityA11yLandmark, CityA11yWard, WorldSummary } from '../../worker/protocol.js';
import { formatSlugLabel } from '../studioHelpers.js';

export const STREET_A11Y_MIN_ZOOM = 13.5;

export interface RealmA11yFeature {
  kind: 'realm';
  id: string;
  polityId: number;
  name: string;
  lon: number;
  lat: number;
  bounds: GeoBounds;
  settlementCount: number;
  subtitle: string;
  description: string;
}

export interface CityA11yFeature {
  kind: 'city';
  id: string;
  settlementId: number;
  polityId: number | null;
  name: string;
  realmName: string | null;
  tierLabel: string;
  population: number;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export interface WardA11yFeature {
  kind: 'ward';
  id: string;
  settlementId: number;
  wardId: string;
  name: string;
  cityName: string;
  landUseLabel: string;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export interface LandmarkA11yFeature {
  kind: 'landmark';
  id: string;
  settlementId: number;
  institutionId: string;
  name: string;
  cityName: string;
  scaleLabel: string;
  lon: number;
  lat: number;
  subtitle: string;
  description: string;
}

export type MapA11yFeature =
  | RealmA11yFeature
  | CityA11yFeature
  | WardA11yFeature
  | LandmarkA11yFeature;

export interface CityA11yNode {
  feature: CityA11yFeature;
  wards: WardA11yFeature[];
  landmarks: LandmarkA11yFeature[];
}

export interface RealmA11yGroup {
  key: string;
  label: string;
  realm: RealmA11yFeature | null;
  cities: CityA11yNode[];
}

export interface CityA11yCacheEntry {
  wards: CityA11yWard[];
  landmarks: CityA11yLandmark[];
}

const TIER_RANK: Record<AdministrativeTier, number> = {
  capital: 4,
  provincial: 3,
  municipal: 2,
  none: 1,
};

function formatTierLabel(tier: AdministrativeTier): string {
  if (tier === 'none') return 'Settlement';
  return formatSlugLabel(tier);
}

export function buildRealmA11yGroups(
  summary: WorldSummary | null,
  cityA11yBySettlement: ReadonlyMap<number, CityA11yCacheEntry>,
  zoom: number,
): RealmA11yGroup[] {
  if (!summary) return [];

  const includeStreet = zoom >= STREET_A11Y_MIN_ZOOM;
  const polityById = new Map(summary.polities.map((p) => [p.id, p]));
  const citiesByPolity = new Map<number | null, CityA11yNode[]>();
  const popByPolity = new Map<number, number>();

  for (const s of summary.settlements) {
    const pid = s.polityId !== null && polityById.has(s.polityId) ? s.polityId : null;
    const realmName = pid !== null ? polityById.get(pid)!.name : null;
    const tierLabel = formatTierLabel(s.administrativeTier);
    const popStr = s.population.toLocaleString('en-US');
    const subtitle = realmName ? `${tierLabel} · ${realmName}` : `${tierLabel} · Unclaimed`;
    const description = realmName
      ? `${tierLabel} of ${realmName}, population ${popStr}. Press Enter to zoom to street level.`
      : `${tierLabel} in Unclaimed Frontier, population ${popStr}. Press Enter to zoom to street level.`;

    const cityFeature: CityA11yFeature = {
      kind: 'city',
      id: `city-${s.id}`,
      settlementId: s.id,
      polityId: pid,
      name: s.name,
      realmName,
      tierLabel,
      population: s.population,
      lon: s.lon,
      lat: s.lat,
      subtitle,
      description,
    };

    const cached = includeStreet ? cityA11yBySettlement.get(s.id) : undefined;
    const wards: WardA11yFeature[] = cached
      ? [...cached.wards]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((w) => {
            const landUseLabel = formatSlugLabel(w.landUse);
            return {
              kind: 'ward',
              id: `ward-${s.id}-${w.id}`,
              settlementId: s.id,
              wardId: w.id,
              name: w.name,
              cityName: s.name,
              landUseLabel,
              lon: w.lon,
              lat: w.lat,
              subtitle: `Ward · ${landUseLabel}`,
              description: `${landUseLabel} ward in ${s.name}. Press Enter to zoom closer.`,
            };
          })
      : [];

    const landmarks: LandmarkA11yFeature[] = cached
      ? [...cached.landmarks]
          .sort((a, b) => a.localizedLabel.localeCompare(b.localizedLabel))
          .map((lm) => {
            const scaleLabel = formatSlugLabel(lm.scale);
            return {
              kind: 'landmark',
              id: `landmark-${s.id}-${lm.institutionId}`,
              settlementId: s.id,
              institutionId: lm.institutionId,
              name: lm.localizedLabel,
              cityName: s.name,
              scaleLabel,
              lon: lm.lon,
              lat: lm.lat,
              subtitle: `Landmark · ${s.name}`,
              description: `${scaleLabel} landmark in ${s.name}. Press Enter to zoom closer.`,
            };
          })
      : [];

    const list = citiesByPolity.get(pid) ?? [];
    list.push({ feature: cityFeature, wards, landmarks });
    citiesByPolity.set(pid, list);
    if (pid !== null) {
      popByPolity.set(pid, (popByPolity.get(pid) ?? 0) + s.population);
    }
  }

  for (const list of citiesByPolity.values()) {
    list.sort((a, b) => {
      const sa = summary.settlements.find((s) => s.id === a.feature.settlementId)!;
      const sb = summary.settlements.find((s) => s.id === b.feature.settlementId)!;
      const rankDiff = (TIER_RANK[sb.administrativeTier] ?? 0) - (TIER_RANK[sa.administrativeTier] ?? 0);
      if (rankDiff !== 0) return rankDiff;
      if (b.feature.population !== a.feature.population) {
        return b.feature.population - a.feature.population;
      }
      return a.feature.name.localeCompare(b.feature.name);
    });
  }

  const sortedPolities = [...summary.polities].sort((a, b) => {
    const popDiff = (popByPolity.get(b.id) ?? 0) - (popByPolity.get(a.id) ?? 0);
    if (popDiff !== 0) return popDiff;
    return a.name.localeCompare(b.name);
  });

  const groups: RealmA11yGroup[] = [];
  for (const polity of sortedPolities) {
    const cities = citiesByPolity.get(polity.id) ?? [];
    const geo = summary.polityGeo?.[polity.id];
    const fallbackBounds = summary.meta.bounds;
    const anchorLon = geo
      ? geo.anchorLon
      : (cities[0]?.feature.lon ?? (fallbackBounds.minLon + fallbackBounds.maxLon) * 0.5);
    const anchorLat = geo
      ? geo.anchorLat
      : (cities[0]?.feature.lat ?? (fallbackBounds.minLat + fallbackBounds.maxLat) * 0.5);
    const bounds = geo?.bounds ?? fallbackBounds;
    const countLabel = `${cities.length} ${cities.length === 1 ? 'settlement' : 'settlements'}`;

    const realmFeature: RealmA11yFeature = {
      kind: 'realm',
      id: `realm-${polity.id}`,
      polityId: polity.id,
      name: polity.name,
      lon: anchorLon,
      lat: anchorLat,
      bounds,
      settlementCount: cities.length,
      subtitle: `Realm · ${countLabel}`,
      description: `Realm with ${countLabel}. Press Enter to fit realm on screen.`,
    };

    groups.push({
      key: `realm-${polity.id}`,
      label: polity.name,
      realm: realmFeature,
      cities,
    });
  }

  const unclaimed = citiesByPolity.get(null);
  if (unclaimed && unclaimed.length > 0) {
    groups.push({
      key: 'realm-unclaimed',
      label: 'Unclaimed Frontier',
      realm: null,
      cities: unclaimed,
    });
  }

  return groups;
}

export function indexA11yFeatures(groups: readonly RealmA11yGroup[]): Map<string, MapA11yFeature> {
  const map = new Map<string, MapA11yFeature>();
  for (const group of groups) {
    if (group.realm) map.set(group.realm.id, group.realm);
    for (const city of group.cities) {
      map.set(city.feature.id, city.feature);
      for (const ward of city.wards) map.set(ward.id, ward);
      for (const lm of city.landmarks) map.set(lm.id, lm);
    }
  }
  return map;
}

export function computeScreenSpaceCanvasTransform(
  screenX: number,
  screenY: number,
  elementWidth: number,
  elementHeight: number,
  offsetY: number = 0,
): { tx: number; ty: number; toDOMMatrix: () => DOMMatrix } {
  const tx = screenX - elementWidth * 0.5;
  const ty = screenY - elementHeight * 0.5 + offsetY;
  return {
    tx,
    ty,
    toDOMMatrix: () => new DOMMatrix().translate(tx, ty),
  };
}
```

- [ ] **Step 4: Add focus, activation, keyboard navigation, and street-level a11y methods to `packages/app/src/lib/worldStore.svelte.ts`**

Update `packages/app/src/lib/worldStore.svelte.ts`:
- Import `STREET_A11Y_MIN_ZOOM, type CityA11yCacheEntry, type MapA11yFeature` from `./map-a11y/model.js`.
- Add reactive fields:
  ```ts
  focusedFeature = $state.raw<MapA11yFeature | null>(null);
  liveAnnouncement = $state('');
  cityA11yVersion = $state(0);
  ```
- Add private fields:
  ```ts
  private cityA11yCache = new Map<number, CityA11yCacheEntry>();
  private cityA11yInFlight = new Set<number>();
  private renderScheduler: (() => void) | null = null;
  ```
- Add `setRenderScheduler(fn: (() => void) | null): void` and helper `requestRender(): void` that calls `this.renderScheduler ? this.renderScheduler() : this.renderer?.renderFrame(performance.now())`.
- Replace direct `this.renderer.renderFrame(performance.now())` calls in `worldStore.svelte.ts` (`syncRendererTransportLayers`, `selectBuiltInStyle`, `toggleOverlay`, `toggleLayer`, `centerAndBookmarkAt`, `handleWorkerMessage` `'generated'` & `'tile'`) with `this.requestRender()` so native HTML-in-Canvas mode always paints through `canvas.onpaint`.
- In `preparePipelineTransition()`:
  ```ts
  this.focusedFeature = null;
  this.cityA11yCache.clear();
  this.cityA11yInFlight.clear();
  this.cityA11yVersion++;
  ```
- In `onCameraMoved()`: call `this.ensureVisibleCityA11y();`.
- Add methods:
  ```ts
  getCityA11yMap(): ReadonlyMap<number, CityA11yCacheEntry> {
    void this.cityA11yVersion;
    return this.cityA11yCache;
  }

  ensureCityA11y(settlementId: number): void {
    if (!this.summary || this.isGenerating) return;
    if (this.cityA11yCache.has(settlementId) || this.cityA11yInFlight.has(settlementId)) return;
    this.cityA11yInFlight.add(settlementId);
    this.post({
      type: 'requestCityA11y',
      requestId: this.nextRequestId++,
      epoch: this.tileEpoch,
      settlementId,
    });
  }

  ensureVisibleCityA11y(): void {
    if (!this.summary || !this.renderer || this.zoom < STREET_A11Y_MIN_ZOOM) return;
    const cam = this.renderer.camera;
    const margin = 120;
    for (const s of this.summary.settlements) {
      const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
      if (
        sx >= -margin &&
        sx <= cam.widthPx + margin &&
        sy >= -margin &&
        sy <= cam.heightPx + margin
      ) {
        this.ensureCityA11y(s.id);
      }
    }
  }

  focusMapFeature(feature: MapA11yFeature, options: { announce?: boolean } = {}): void {
    const safeLon = Math.max(-180, Math.min(180, feature.lon));
    const safeLat = clampLat(feature.lat);
    if (this.renderer) {
      this.renderer.camera.centerAtInInsets(safeLon, safeLat, this.computeVisibleInsets());
      this.syncCameraFromRenderer();
    } else {
      this.centerLon = safeLon;
      this.centerLat = safeLat;
    }
    this.focusedFeature = feature;
    this.cursorLon = safeLon;
    this.cursorLat = safeLat;
    this.inspectAt(safeLon, safeLat);
    this.saveCamera();
    if (options.announce !== false) {
      this.liveAnnouncement = `Centered on ${feature.name}, ${feature.subtitle}.`;
    }
    this.ensureVisibleCityA11y();
    this.requestRender();
  }

  activateMapFeature(feature: MapA11yFeature): void {
    const insets = this.computeVisibleInsets();
    if (this.renderer) {
      if (feature.kind === 'realm') {
        this.renderer.camera.fitBoundsInInsets(feature.bounds, insets);
      } else if (feature.kind === 'city') {
        this.renderer.camera.centerAtInInsets(
          feature.lon,
          feature.lat,
          insets,
          Math.max(this.renderer.camera.zoom, 15),
        );
        this.ensureCityA11y(feature.settlementId);
      } else if (feature.kind === 'ward') {
        this.renderer.camera.centerAtInInsets(
          feature.lon,
          feature.lat,
          insets,
          Math.max(this.renderer.camera.zoom, 16.5),
        );
      } else {
        this.renderer.camera.centerAtInInsets(
          feature.lon,
          feature.lat,
          insets,
          Math.max(this.renderer.camera.zoom, 17.5),
        );
      }
      this.syncCameraFromRenderer();
    }
    this.focusedFeature = feature;
    this.cursorLon = feature.lon;
    this.cursorLat = feature.lat;
    this.inspectAt(feature.lon, feature.lat);
    this.saveCamera();
    this.liveAnnouncement =
      feature.kind === 'realm'
        ? `Framed realm ${feature.name}.`
        : `Zoomed to ${feature.name} at zoom ${this.zoom.toFixed(1)}.`;
    this.ensureVisibleCityA11y();
    this.requestRender();
  }

  clearFocusedFeature(): void {
    if (this.focusedFeature === null) return;
    this.focusedFeature = null;
    this.requestRender();
  }

  panByKeyboard(dxPx: number, dyPx: number, directionLabel: string): void {
    if (!this.renderer) return;
    this.renderer.camera.panPixels(dxPx, dyPx);
    this.onCameraMoved();
    this.cursorLon = this.centerLon;
    this.cursorLat = this.centerLat;
    this.inspectAt(this.centerLon, this.centerLat);
    this.liveAnnouncement = `Panned map ${directionLabel}.`;
    this.requestRender();
  }

  zoomByKeyboard(deltaZoom: number): void {
    if (!this.renderer) return;
    const insets = this.computeVisibleInsets();
    const anchorX = insets.left + (this.viewportWidth - insets.left - insets.right) * 0.5;
    const anchorY = insets.top + (this.viewportHeight - insets.top - insets.bottom) * 0.5;
    this.renderer.camera.zoomAtScreenPoint(deltaZoom, anchorX, anchorY);
    this.onCameraMoved();
    this.liveAnnouncement = `Zoom level ${this.zoom.toFixed(1)}.`;
    this.requestRender();
  }

  resetViewByKeyboard(): void {
    if (!this.renderer || !this.summary) return;
    this.renderer.camera.fitBoundsInInsets(this.summary.meta.bounds, this.computeVisibleInsets());
    this.onCameraMoved();
    this.liveAnnouncement = 'Reset map view to full world.';
    this.requestRender();
  }
  ```
- In `handleWorkerMessage`, handle `msg.type === 'cityA11y'`:
  ```ts
    if (msg.type === 'cityA11y') {
      if (msg.epoch < this.tileEpoch) return;
      this.cityA11yInFlight.delete(msg.settlementId);
      this.cityA11yCache.set(msg.settlementId, {
        wards: msg.wards,
        landmarks: msg.landmarks,
      });
      this.cityA11yVersion++;
      return;
    }
  ```

- [ ] **Step 5: Run app unit tests to verify everything passes**

Run: `npx vitest run packages/app/test/map-a11y.test.ts packages/app/test/map-a11y-worker.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit Task 4**

```bash
git add packages/app/src/lib/map-a11y/feature-detect.ts packages/app/src/lib/map-a11y/model.ts packages/app/src/lib/worldStore.svelte.ts packages/app/test/map-a11y.test.ts
git commit -m "feat(app): add map-a11y model, HTML-in-Canvas detection, and store focus/keyboard APIs" -- packages/app/src/lib/map-a11y/feature-detect.ts packages/app/src/lib/map-a11y/model.ts packages/app/src/lib/worldStore.svelte.ts packages/app/test/map-a11y.test.ts
```

---

### Task 5: Semantic Map A11y Components, Lazy Fallback Overlay, & MapViewport Integration (`@fantasy-maps/app`)

**Files:**
- Modify: `packages/app/index.html` (add `.visually-hidden` utility compliant with `css-units.test.ts`)
- Modify: `packages/app/src/lib/components/GeneratorPanel.svelte:86-97` (add `id="studio-controls-start"`)
- Create: `packages/app/src/lib/components/MapA11yContent.svelte`
- Create: `packages/app/src/lib/components/MapA11yFallbackOverlay.svelte`
- Modify: `packages/app/src/lib/components/MapViewport.svelte`

**Interfaces:**
- Consumes: `supportsHtmlInCanvas`, `HtmlInCanvasElement`, `CanvasPaintEventLike`, `buildRealmA11yGroups`, `indexA11yFeatures`, `computeScreenSpaceCanvasTransform`, `WorldStudioStore`.
- Produces:
  - Native `<canvas content="drawable">` hosting `MapA11yContent` directly with `drawable` focus badge + `drawable` feature buttons, `ResizeObserver` (`device-pixel-content-box`), `canvas.onpaint`/`requestPaint()`, `renderer.syncHtmlFocusOverlay()`, `updateElementGeometry`/`clearElementGeometry`.
  - Lazy-loaded `MapA11yFallbackOverlay.svelte` (only loaded via `import('./MapA11yFallbackOverlay.svelte')` when `!supportsHtmlInCanvas()`).
  - `selectionchange` Find-in-Page auto-centering, keyboard pan/zoom/reset, polite live region, skip link.

- [ ] **Step 1: Add `.visually-hidden` utility to `packages/app/index.html` and skip target `id` to `GeneratorPanel.svelte`**

In `packages/app/index.html` inside `<style>` (note: uses `0.25rem` multiples, zero `px` units on width/height/margin so `css-units.test.ts` passes):

```css
      .visually-hidden:where(:not(:focus-within, :active)) {
        position: absolute;
        clip-path: inset(50%);
        overflow: hidden;
        width: 0.25rem;
        height: 0.25rem;
        margin: -0.25rem;
        padding: 0;
        border: 0;
        white-space: nowrap;
      }
```

In `packages/app/src/lib/components/GeneratorPanel.svelte` on the Atlas `<button bind:this={toggleBtnEl} ...>`:
Add `id="studio-controls-start"`.

- [ ] **Step 2: Create `packages/app/src/lib/components/MapA11yContent.svelte`**

Create `packages/app/src/lib/components/MapA11yContent.svelte`:

```svelte
<script lang="ts">
  import type { MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';

  let {
    groups,
    focusedFeature,
    htmlInCanvas,
    onFocusFeature,
    onActivateFeature,
    onBadgeElChange,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    htmlInCanvas: boolean;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onBadgeElChange?: (el: HTMLElement | null) => void;
    onNavElChange?: (el: HTMLElement | null) => void;
  } = $props();

  let badgeEl: HTMLDivElement | undefined = $state();
  let navEl: HTMLElement | undefined = $state();

  $effect(() => {
    onBadgeElChange?.(badgeEl ?? null);
  });

  $effect(() => {
    onNavElChange?.(navEl ?? null);
  });

  const drawableAttr = $derived(htmlInCanvas ? '' : undefined);
</script>

<h1 class="visually-hidden">Fantasy World Map</h1>

<a
  href="#studio-controls-start"
  class="map-skip-link visually-hidden"
  data-testid="map-skip-link"
  drawable={drawableAttr}
>
  Skip map locations to studio controls
</a>

<nav
  bind:this={navEl}
  class="map-a11y-nav"
  aria-label="Map locations"
  data-testid="map-a11y-nav"
>
  <ul role="list" class="map-a11y-list">
    {#each groups as group (group.key)}
      <li class="map-a11y-realm-item">
        {#if group.realm}
          {@const realm = group.realm}
          <button
            type="button"
            class="map-a11y-btn map-a11y-realm-btn"
            class:is-focused={focusedFeature?.id === realm.id}
            data-testid="map-feature-{realm.id}"
            data-map-feature-id={realm.id}
            data-map-feature-kind="realm"
            aria-description={realm.description}
            drawable={drawableAttr}
            onfocus={() => onFocusFeature(realm)}
            onclick={() => onActivateFeature(realm)}
          >
            {realm.name}
          </button>
        {:else}
          <span class="map-a11y-group-label">{group.label}</span>
        {/if}

        {#if group.cities.length > 0}
          <ul role="list" class="map-a11y-list">
            {#each group.cities as cityNode (cityNode.feature.id)}
              {@const city = cityNode.feature}
              <li class="map-a11y-city-item">
                <button
                  type="button"
                  class="map-a11y-btn map-a11y-city-btn"
                  class:is-focused={focusedFeature?.id === city.id}
                  data-testid="map-feature-{city.id}"
                  data-map-feature-id={city.id}
                  data-map-feature-kind="city"
                  aria-description={city.description}
                  drawable={drawableAttr}
                  onfocus={() => onFocusFeature(city)}
                  onclick={() => onActivateFeature(city)}
                >
                  {city.name}
                </button>

                {#if cityNode.wards.length > 0 || cityNode.landmarks.length > 0}
                  <ul role="list" class="map-a11y-list" aria-label="{city.name} districts and landmarks">
                    {#each cityNode.wards as ward (ward.id)}
                      <li>
                        <button
                          type="button"
                          class="map-a11y-btn map-a11y-ward-btn"
                          class:is-focused={focusedFeature?.id === ward.id}
                          data-testid="map-feature-{ward.id}"
                          data-map-feature-id={ward.id}
                          data-map-feature-kind="ward"
                          aria-description={ward.description}
                          drawable={drawableAttr}
                          onfocus={() => onFocusFeature(ward)}
                          onclick={() => onActivateFeature(ward)}
                        >
                          {ward.name}
                        </button>
                      </li>
                    {/each}
                    {#each cityNode.landmarks as lm (lm.id)}
                      <li>
                        <button
                          type="button"
                          class="map-a11y-btn map-a11y-landmark-btn"
                          class:is-focused={focusedFeature?.id === lm.id}
                          data-testid="map-feature-{lm.id}"
                          data-map-feature-id={lm.id}
                          data-map-feature-kind="landmark"
                          aria-description={lm.description}
                          drawable={drawableAttr}
                          onfocus={() => onFocusFeature(lm)}
                          onclick={() => onActivateFeature(lm)}
                        >
                          {lm.name}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </li>
    {/each}
  </ul>
</nav>

{#if focusedFeature}
  <div
    bind:this={badgeEl}
    class="map-focus-badge"
    data-testid="map-focus-badge"
    data-feature-id={focusedFeature.id}
    data-feature-kind={focusedFeature.kind}
    aria-hidden="true"
    drawable={drawableAttr}
  >
    <span class="focus-reticle"></span>
    <span class="focus-pill">
      <span class="focus-title">{focusedFeature.name}</span>
      <span class="focus-subtitle">{focusedFeature.subtitle}</span>
    </span>
  </div>
{/if}

<style>
  .map-skip-link:focus,
  .map-skip-link:focus-visible {
    position: fixed;
    top: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
    padding: 0.5rem 1rem;
    border-radius: 4px;
    border: 2px solid var(--accent-brass);
    background: var(--panel-elevated);
    color: var(--text-primary);
    font-size: 0.75rem;
    font-weight: 600;
    text-decoration: none;
    pointer-events: auto;
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.55);
  }

  .map-a11y-nav {
    position: absolute;
    top: 0;
    left: 0;
    margin: 0;
    padding: 0;
    pointer-events: none;
  }

  .map-a11y-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .map-a11y-group-label {
    position: absolute;
    clip-path: inset(50%);
    overflow: hidden;
    width: 0.25rem;
    height: 0.25rem;
    white-space: nowrap;
  }

  .map-a11y-btn {
    display: inline-block;
    min-width: 1.5rem;
    min-height: 1.5rem;
    padding: 0.25rem 0.5rem;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
  }

  .map-a11y-btn:focus-visible {
    outline: 3px solid var(--accent-brass);
    outline-offset: 2px;
  }

  .map-focus-badge {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
    padding: 0.25rem;
    pointer-events: none;
    user-select: none;
    width: max-content;
  }

  .focus-reticle {
    display: block;
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 99rem;
    border: 3px solid var(--accent-brass-strong);
    box-shadow: 0 0 0 2px rgba(18, 22, 29, 0.92);
    background: rgba(212, 180, 117, 0.16);
  }

  .focus-pill {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    padding: 0.25rem 0.5rem;
    border-radius: 4px;
    border: 1px solid var(--accent-brass);
    background: rgba(18, 22, 29, 0.94);
    color: var(--text-primary);
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.6);
    white-space: nowrap;
  }

  .focus-title {
    font-family: var(--font-display);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.2;
    color: var(--text-primary);
  }

  .focus-subtitle {
    font-family: var(--font-sans);
    font-size: 0.75rem;
    line-height: 1.2;
    color: var(--accent-brass);
  }

  @media (prefers-reduced-motion: reduce) {
    .map-focus-badge,
    .focus-reticle {
      transition: none;
      animation: none;
    }
  }
</style>
```

- [ ] **Step 3: Create lazy-loaded `packages/app/src/lib/components/MapA11yFallbackOverlay.svelte`**

Create `packages/app/src/lib/components/MapA11yFallbackOverlay.svelte`:

```svelte
<script lang="ts">
  import type { MapA11yFeature, RealmA11yGroup } from '../map-a11y/model.js';
  import MapA11yContent from './MapA11yContent.svelte';

  let {
    groups,
    focusedFeature,
    focusedScreenPos,
    onFocusFeature,
    onActivateFeature,
    onNavElChange,
  }: {
    groups: readonly RealmA11yGroup[];
    focusedFeature: MapA11yFeature | null;
    focusedScreenPos: [number, number] | null;
    onFocusFeature: (feature: MapA11yFeature) => void;
    onActivateFeature: (feature: MapA11yFeature) => void;
    onNavElChange?: (el: HTMLElement | null) => void;
  } = $props();

  let badgeEl: HTMLElement | null = $state(null);

  $effect(() => {
    if (!badgeEl || !focusedScreenPos) return;
    const [sx, sy] = focusedScreenPos;
    badgeEl.style.position = 'absolute';
    badgeEl.style.left = '0';
    badgeEl.style.top = '0';
    badgeEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -18%)`;
  });
</script>

<div class="map-a11y-fallback-overlay" data-testid="map-a11y-fallback-overlay">
  <MapA11yContent
    {groups}
    {focusedFeature}
    htmlInCanvas={false}
    {onFocusFeature}
    {onActivateFeature}
    onBadgeElChange={(el) => (badgeEl = el)}
    {onNavElChange}
  />
</div>

<style>
  .map-a11y-fallback-overlay {
    position: absolute;
    inset: 0;
    z-index: 10;
    pointer-events: none;
    overflow: hidden;
  }
</style>
```

- [ ] **Step 4: Wire `MapViewport.svelte` for native HTML-in-Canvas + lazy fallback + Find-in-Page + keyboard controls**

Update `packages/app/src/lib/components/MapViewport.svelte`:
- Statically import `MapA11yContent` (for native HTML-in-Canvas path), `supportsHtmlInCanvas`, `buildRealmA11yGroups`, `indexA11yFeatures`, `computeScreenSpaceCanvasTransform`.
- Do **NOT** statically import `MapA11yFallbackOverlay`. Instead, declare:
  ```ts
  type FallbackComponent = typeof import('./MapA11yFallbackOverlay.svelte').default;
  const htmlInCanvas = supportsHtmlInCanvas();
  let FallbackOverlay: FallbackComponent | null = $state(null);
  ```
- Inside `onMount`:
  - If `!htmlInCanvas`, lazily load:
    ```ts
    void import('./MapA11yFallbackOverlay.svelte').then((mod) => {
      if (!unmounted) FallbackOverlay = mod.default;
    });
    ```
  - Set up a single `ResizeObserver` observing `canvasEl` with `{ box: 'device-pixel-content-box' }` when `typeof ResizeObserverEntry !== 'undefined' && 'devicePixelContentBoxSize' in ResizeObserverEntry.prototype`, updating `canvasEl.width`/`canvasEl.height`, `r.camera.resize(w, h)`, `store.syncCameraFromRenderer()`, and requesting paint/render.
  - When `htmlInCanvas`:
    - Attach `htmlCanvas.onpaint = (event) => handleCanvasPaint(event)`.
    - Register `store.setRenderScheduler(() => schedulePaint())` where `schedulePaint()` calls `htmlCanvas.requestPaint?.()` (falling back to `r.renderFrame(performance.now())` if `requestPaint` is absent).
  - Attach `document.addEventListener('selectionchange', onSelectionChange)` and clean up in `onMount` teardown (disconnect `ResizeObserver`, clear `htmlCanvas.onpaint = null`, clear `store.setRenderScheduler(null)`, remove `selectionchange`).
- Derived reactive values:
  ```ts
  const a11yGroups = $derived(
    buildRealmA11yGroups(store.summary, store.getCityA11yMap(), store.zoom),
  );
  const featureById = $derived(indexA11yFeatures(a11yGroups));
  const focusedScreenPos = $derived.by((): [number, number] | null => {
    const f = store.focusedFeature;
    if (!f) return null;
    // Touch camera state so Svelte re-evaluates when camera pans/zooms/resizes
    const _camDeps = [
      store.centerLon,
      store.centerLat,
      store.zoom,
      store.viewportWidth,
      store.viewportHeight,
    ];
    void _camDeps;
    const r = store.getRenderer();
    if (!r) return null;
    return r.camera.lonLatToScreen(f.lon, f.lat);
  });
  ```
- Mark `focusBadgeDirty = true` in a `$effect` whenever `store.focusedFeature` or `focusBadgeEl` changes, and call `schedulePaint()`.
- Implement `handleCanvasPaint(event: CanvasPaintEventLike)`:
  1. Get renderer `r = store.getRenderer()`; if `!r`, return.
  2. If `store.focusedFeature && focusBadgeEl`:
     - If `focusBadgeDirty || event.changedElements?.includes(focusBadgeEl)`:
       - Call `const ok = r.syncHtmlFocusOverlay(focusBadgeEl);`
       - If `ok`, set `focusBadgeDirty = false`.
     - Compute `[sx, sy] = r.camera.lonLatToScreen(store.focusedFeature.lon, store.focusedFeature.lat)`.
     - Set `r.setHtmlFocusOverlay({ screenX: sx, screenY: sy, cssWidth: focusBadgeEl.offsetWidth || 120, cssHeight: focusBadgeEl.offsetHeight || 56 })`.
  3. Else call `r.setHtmlFocusOverlay(null)`.
  4. Call `r.renderFrame(performance.now())`.
  5. Sync `drawable` element geometry via `syncDrawableGeometries(htmlCanvas, r)`:
     - Iterate `[data-map-feature-id]` buttons inside `navEl`:
       - If projected `[sx, sy]` is within `[-64, width + 64] x [-64, height + 64]`, call `htmlCanvas.updateElementGeometry?.(btn, { canvasTransform: computeScreenSpaceCanvasTransform(sx, sy, btn.offsetWidth || 24, btn.offsetHeight || 24).toDOMMatrix(), preserveHitTestOrder: true })` and add `btn` to `activeGeometryEls` (`WeakSet<HTMLElement>`).
       - Else if `activeGeometryEls.has(btn)`, call `htmlCanvas.clearElementGeometry?.(btn)` and delete from `activeGeometryEls`.
     - For `focusBadgeEl`: if focused, call `updateElementGeometry` centered on `(sx, sy)`; else if tracked, call `clearElementGeometry`.
     - Wrap `updateElementGeometry`/`clearElementGeometry` in guarded `try/catch` with a one-time warning flag.
- Implement `onSelectionChange()` for Find-in-Page (`Ctrl+F`):
  - Read `const sel = document.getSelection(); const node = sel?.anchorNode;`.
  - Resolve `const el = node instanceof Element ? node : node?.parentElement;`.
  - Find `const btn = el?.closest?.('[data-map-feature-id]') as HTMLElement | null;`.
  - Verify `btn && navEl?.contains(btn)`.
  - Look up `const feature = featureById.get(btn.dataset.mapFeatureId ?? '');`.
  - If `feature && store.focusedFeature?.id !== feature.id`, call `store.focusMapFeature(feature)`.
- Implement `onCanvasKeyDown(e: KeyboardEvent)`:
  - Only handle when `e.target === canvasEl`.
  - `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`: pan by `e.shiftKey ? 320 : 120` px via `store.panByKeyboard(...)`, `e.preventDefault()`.
  - `+` / `=`: `store.zoomByKeyboard(0.8)`, `e.preventDefault()`.
  - `-` / `_`: `store.zoomByKeyboard(-0.8)`, `e.preventDefault()`.
  - `0`: `store.resetViewByKeyboard()`, `e.preventDefault()`.
- Defer `canvasEl.setPointerCapture(e.pointerId)` until pointer drag distance exceeds 3px in `onPointerMove`, and on short click (< 6px) when `e.target === canvasEl`, call `store.clearFocusedFeature()` alongside `store.centerAndBookmarkAt(lon, lat)`.
- Render template:
  ```svelte
  <div class="map-viewport-shell">
    <canvas
      bind:this={canvasEl}
      class="map-canvas"
      data-testid="map-canvas"
      tabindex="0"
      content={htmlInCanvas ? 'drawable' : undefined}
      aria-label="Interactive fantasy world map"
      aria-describedby="map-keyboard-help"
      ...existing data-* attributes...
      onkeydown={onCanvasKeyDown}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={onPointerCancel}
      onwheel={onWheel}
      style:cursor={isInteracting ? 'grabbing' : 'grab'}
    >
      {#if htmlInCanvas}
        <MapA11yContent
          groups={a11yGroups}
          focusedFeature={store.focusedFeature}
          htmlInCanvas={true}
          onFocusFeature={(f) => store.focusMapFeature(f)}
          onActivateFeature={(f) => store.activateMapFeature(f)}
          onBadgeElChange={(el) => (focusBadgeEl = el)}
          onNavElChange={(el) => (navEl = el)}
        />
      {/if}
    </canvas>

    {#if !htmlInCanvas && FallbackOverlay}
      <FallbackOverlay
        groups={a11yGroups}
        focusedFeature={store.focusedFeature}
        {focusedScreenPos}
        onFocusFeature={(f) => store.focusMapFeature(f)}
        onActivateFeature={(f) => store.activateMapFeature(f)}
        onNavElChange={(el) => (navEl = el)}
      />
    {/if}

    <p id="map-keyboard-help" class="visually-hidden">
      Use arrow keys to pan, plus and minus to zoom, 0 to reset view, or Tab to navigate realms and cities.
    </p>
    <div
      class="visually-hidden"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="map-live-region"
    >
      {store.liveAnnouncement}
    </div>
  </div>
  ```
  With `.map-viewport-shell { position: relative; width: 100%; height: 100%; }`.

- [ ] **Step 5: Run Vitest (including `css-units.test.ts` and `icon-names.test.ts`) and build `@fantasy-maps/app`**

Run: `npx vitest run packages/app/test/ packages/renderer/test/ && pnpm --filter @fantasy-maps/app build`
Expected: All tests PASS (including `css-units.test.ts` and `icon-names.test.ts`) and Vite build produces a separate lazy chunk for `MapA11yFallbackOverlay`.

- [ ] **Step 6: Commit Task 5**

```bash
git add packages/app/index.html packages/app/src/lib/components/GeneratorPanel.svelte packages/app/src/lib/components/MapA11yContent.svelte packages/app/src/lib/components/MapA11yFallbackOverlay.svelte packages/app/src/lib/components/MapViewport.svelte
git commit -m "feat(app): implement HTML-in-Canvas map accessibility with lazy CSS fallback" -- packages/app/index.html packages/app/src/lib/components/GeneratorPanel.svelte packages/app/src/lib/components/MapA11yContent.svelte packages/app/src/lib/components/MapA11yFallbackOverlay.svelte packages/app/src/lib/components/MapViewport.svelte
```

---

### Task 6: Playwright E2E Verification (Fallback Mode + Shimmed Native HTML-in-Canvas Mode + Regression Check)

**Files:**
- Create: `packages/app/e2e/map-a11y.spec.ts`

**Interfaces:**
- Consumes: `data-testid="map-canvas"`, `data-testid="map-a11y-nav"`, `data-testid="map-a11y-fallback-overlay"`, `data-testid="map-skip-link"`, `data-testid="map-focus-badge"`, `data-testid="map-live-region"`, `[data-map-feature-kind="city"]`, `[data-map-feature-kind="ward"]`, `[data-map-feature-kind="landmark"]`, `data-testid="inspector-settlement"`.

- [ ] **Step 1: Write Playwright E2E spec in `packages/app/e2e/map-a11y.spec.ts`**

Create `packages/app/e2e/map-a11y.spec.ts`:

```ts
import { expect, test } from '@playwright/test';
import { waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

test('fallback mode: cities and realms are accessible, focus & Find-in-Page center them, Enter zooms to street-level wards/landmarks, and keyboard pan/zoom works', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto('/');
  await waitForWorld(page);

  const canvas = page.getByTestId('map-canvas');
  const nav = page.getByTestId('map-a11y-nav');

  // Standard Chromium without HTML-in-Canvas mounts the lazy fallback overlay
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toBeAttached();
  await expect(nav).toBeAttached();

  // Skip link targets studio controls
  const skipLink = page.getByTestId('map-skip-link');
  await expect(skipLink).toHaveAttribute('href', '#studio-controls-start');

  // Cities exist as native buttons inside the accessible nav
  const cityButtons = nav.locator('button[data-map-feature-kind="city"]');
  const cityCount = await cityButtons.count();
  expect(cityCount).toBeGreaterThan(2);

  // Focusing the first city centers it, updates FeatureInspector, shows focus badge, and announces it
  const firstCity = cityButtons.first();
  const firstCityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  const focusBadge = page.getByTestId('map-focus-badge');
  await expect(focusBadge).toBeVisible();
  await expect(focusBadge).toContainText(firstCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(firstCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(firstCityName);

  // Focusing a different city changes camera center to that city
  const lonAfterFirst = Number(await canvas.getAttribute('data-center-lon'));
  const latAfterFirst = Number(await canvas.getAttribute('data-center-lat'));

  const secondCity = cityButtons.nth(1);
  const secondCityName = ((await secondCity.textContent()) ?? '').trim();
  await secondCity.focus();

  await expect(focusBadge).toContainText(secondCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(secondCityName, {
    timeout: 10_000,
  });
  const lonAfterSecond = Number(await canvas.getAttribute('data-center-lon'));
  const latAfterSecond = Number(await canvas.getAttribute('data-center-lat'));
  expect(Math.hypot(lonAfterSecond - lonAfterFirst, latAfterSecond - latAfterFirst)).toBeGreaterThan(
    0.05,
  );

  // Simulate Find-in-Page (Ctrl+F) selecting text inside the third city button -> auto-centers it
  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  await thirdCity.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(focusBadge).toContainText(thirdCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(thirdCityName, {
    timeout: 10_000,
  });

  // Activating the city (Enter) zooms to street level and exposes wards/landmarks
  await thirdCity.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(14.5);

  const streetButtons = nav.locator(
    'button[data-map-feature-kind="ward"], button[data-map-feature-kind="landmark"]',
  );
  await expect
    .poll(async () => await streetButtons.count(), { timeout: 15_000 })
    .toBeGreaterThan(0);

  // Focusing a ward/landmark updates focus badge
  const firstStreetFeature = streetButtons.first();
  const streetName = ((await firstStreetFeature.textContent()) ?? '').trim();
  await firstStreetFeature.focus();
  await expect(focusBadge).toContainText(streetName);

  // Keyboard pan & zoom on the canvas itself
  await canvas.focus();
  const zoomBefore = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('-');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')))
    .toBeLessThan(zoomBefore);

  const lonBeforePan = Number(await canvas.getAttribute('data-center-lon'));
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-center-lon')))
    .not.toBeCloseTo(lonBeforePan, 5);

  expect(pageErrors).toEqual([]);
});

test('native HTML-in-Canvas mode: mounts inside <canvas content="drawable">, never loads fallback overlay, and drives onpaint + texElementSubImage2D + updateElementGeometry', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.addInitScript(() => {
    const telemetry = {
      requestPaintCalls: 0,
      captureCalls: 0,
      texElementSubImage2DCalls: 0,
      updateGeometryCalls: 0,
      clearGeometryCalls: 0,
    };
    (window as unknown as Record<string, unknown>).__htmlInCanvasTelemetry = telemetry;

    Object.defineProperty(HTMLCanvasElement.prototype, 'content', {
      configurable: true,
      get() {
        return this.getAttribute('content') ?? '';
      },
      set(val: string) {
        this.setAttribute('content', val);
      },
    });

    const paintScheduled = new WeakSet<HTMLCanvasElement>();
    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).requestPaint = function (
      this: HTMLCanvasElement & { onpaint?: ((ev: Event) => void) | null },
    ) {
      telemetry.requestPaintCalls++;
      if (paintScheduled.has(this)) return;
      paintScheduled.add(this);
      requestAnimationFrame(() => {
        paintScheduled.delete(this);
        const ev = new Event('paint') as Event & { changedElements?: Element[] };
        ev.changedElements = Array.from(this.querySelectorAll('[drawable]'));
        this.onpaint?.(ev);
      });
    };

    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).captureElementImage =
      function (element: Element) {
        telemetry.captureCalls++;
        const rect = element.getBoundingClientRect();
        return {
          width: Math.max(64, Math.ceil(rect.width || 120)),
          height: Math.max(32, Math.ceil(rect.height || 48)),
          close() {},
        };
      };

    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).updateElementGeometry =
      function () {
        telemetry.updateGeometryCalls++;
      };

    (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).clearElementGeometry =
      function () {
        telemetry.clearGeometryCalls++;
      };

    (WebGL2RenderingContext.prototype as unknown as Record<string, unknown>).texElementSubImage2D =
      function () {
        telemetry.texElementSubImage2DCalls++;
      };
  });

  await page.goto('/');
  await waitForWorld(page);

  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('content', 'drawable');

  // Fallback overlay must NEVER be mounted in native HTML-in-Canvas mode
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toHaveCount(0);

  // Semantic nav is mounted directly inside <canvas>
  const navInsideCanvas = canvas.locator('[data-testid="map-a11y-nav"]');
  await expect(navInsideCanvas).toHaveCount(1);

  // Focus a city button inside <canvas> -> centers map, triggers onpaint + texElementSubImage2D + updateElementGeometry
  const firstCity = navInsideCanvas.locator('button[data-map-feature-kind="city"]').first();
  const cityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  await expect(page.getByTestId('inspector-settlement')).toContainText(cityName, {
    timeout: 10_000,
  });

  await expect
    .poll(async () => {
      return await page.evaluate(() => {
        const t = (window as unknown as Record<string, Record<string, number>>)
          .__htmlInCanvasTelemetry;
        return t
          ? {
              requestPaint: t.requestPaintCalls,
              capture: t.captureCalls,
              texSub: t.texElementSubImage2DCalls,
              geo: t.updateGeometryCalls,
            }
          : null;
      });
    })
    .toMatchObject({
      requestPaint: expect.any(Number),
      capture: expect.any(Number),
      texSub: expect.any(Number),
      geo: expect.any(Number),
    });

  const stats = await page.evaluate(
    () => (window as unknown as Record<string, Record<string, number>>).__htmlInCanvasTelemetry!,
  );
  expect(stats.requestPaintCalls).toBeGreaterThan(0);
  expect(stats.captureCalls).toBeGreaterThan(0);
  expect(stats.texElementSubImage2DCalls).toBeGreaterThan(0);
  expect(stats.updateGeometryCalls).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});
```

- [ ] **Step 2: Run the new E2E test suite**

Run: `pnpm --filter @fantasy-maps/app test:e2e e2e/map-a11y.spec.ts`
Expected: Both tests PASS.

- [ ] **Step 3: Run regression verification across Vitest and existing E2E specs**

Run: `pnpm --filter @fantasy-maps/renderer build && npx vitest run packages/renderer/test/ packages/app/test/ && pnpm --filter @fantasy-maps/app test:e2e e2e/persistence.spec.ts`
Expected: All PASS with zero regressions.

- [ ] **Step 4: Commit Task 6**

```bash
git add packages/app/e2e/map-a11y.spec.ts
git commit -m "test(e2e): verify HTML-in-Canvas and lazy fallback map accessibility" -- packages/app/e2e/map-a11y.spec.ts
```

---

## Self-Review Against Spec

1. **Spec coverage:**
   - Feature detection (`'content' in HTMLCanvasElement.prototype`) + lazy fallback only when unsupported -> Tasks 4 & 5.
   - Realm geometry summaries (`polityGeo`) + street-level on-demand wards/landmarks (`requestCityA11y` at `z >= 13.5`) -> Tasks 3 & 4.
   - `ViewportCamera.lonLatToScreen` & `centerAtInInsets` -> Task 1.
   - WebGL2 `HtmlOverlayPass` (`captureElementImage`, mutable `RGBA8` `texImage2D` single-alloc/resize-only, `LINEAR` filter, `texElementSubImage2D`, context restore) -> Task 2.
   - Semantic DOM (skip link, `<h1>`, `<nav>`, `<ul role="list">`, native `<button>` with `aria-description`, `drawable` focus badge, polite live region) -> Task 5.
   - Keyboard pan/zoom (`Arrow`, `+`/`-`, `0`), focus centering, `Enter`/`Space` zoom activation, `selectionchange` Find-in-Page centering -> Tasks 4 & 5.
   - `ResizeObserver` (`device-pixel-content-box`), `onpaint`/`requestPaint`, `updateElementGeometry`/`clearElementGeometry`, deferred `setPointerCapture` -> Task 5.
   - Unit + Playwright E2E tests for both fallback and native shimmed paths -> Tasks 1, 2, 3, 4, 6.
2. **Placeholder scan:** Zero TBDs, TODOs, or omitted code blocks.
3. **Type consistency:** Every exported symbol (`lonLatToScreen`, `centerAtInInsets`, `HtmlOverlayPass`, `HtmlOverlayPlacement`, `syncHtmlFocusOverlay`, `setHtmlFocusOverlay`, `PolityGeoSummary`, `CityA11yWard`, `CityA11yLandmark`, `supportsHtmlInCanvas`, `MapA11yFeature`, `buildRealmA11yGroups`, `indexA11yFeatures`, `computeScreenSpaceCanvasTransform`, `focusMapFeature`, `activateMapFeature`, `clearFocusedFeature`) matches identically across producer and consumer tasks.
