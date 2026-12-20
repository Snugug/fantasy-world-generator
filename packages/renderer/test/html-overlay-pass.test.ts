import { describe, expect, it, vi } from 'vitest';
import { HtmlOverlayPass } from '../src/html-overlay-pass.js';
import { FANTASY_PARCHMENT_STYLE, MapRenderer } from '../src/index.js';
import {
  createCanvasEventListeners,
  WEBGL2_CONSTANTS,
  WEBGL2_CORE_NOOPS,
} from './helpers/mock-webgl2.js';

function createOverlayGlMock() {
  const spies = {
    texImage2D: vi.fn(),
    texElementSubImage2D: vi.fn(),
    texParameteri: vi.fn(),
    drawArrays: vi.fn(),
    deleteTexture: vi.fn(),
    deleteProgram: vi.fn(),
    deleteVertexArray: vi.fn(),
    deleteBuffer: vi.fn(),
    uniform4f: vi.fn(),
    bindFramebuffer: vi.fn(),
    enable: vi.fn(),
    blendFunc: vi.fn(),
  };

  const gl = {
    ...WEBGL2_CONSTANTS,
    ...WEBGL2_CORE_NOOPS,
    ...spies,
    createTexture: () => ({ id: 'tex' }),
  };

  return { gl: gl as unknown as WebGL2RenderingContext, ...spies };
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

function createRendererTestHarness(dims: { width: number; height: number } | Error = { width: 120, height: 40 }) {
  const base = createOverlayGlMock();
  const gl = {
    ...base.gl,
    scissor: () => {},
  } as unknown as WebGL2RenderingContext;

  const { listeners, addEventListener, removeEventListener } = createCanvasEventListeners();
  const fake = createFakeHtmlCanvas(dims);
  const canvas = {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    requestPaint: fake.requestPaint,
    captureElementImage: fake.captureElementImage,
    addEventListener,
    removeEventListener,
    getContext: () => gl,
  } as unknown as HTMLCanvasElement;

  return {
    ...base,
    gl,
    canvas,
    listeners,
    requestPaint: fake.requestPaint,
    captureElementImage: fake.captureElementImage,
    close: fake.close,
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

  it('uses getElementImageDefaultSize when captureElementImage omits dimensions (Chromium 158 API)', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const requestPaint = vi.fn();
    const close = vi.fn();
    const captureElementImage = vi.fn(() => ({ close }));
    const getElementImageDefaultSize = vi.fn(() => ({ width: 120.4, height: 47.1 }));
    const canvas = {
      requestPaint,
      captureElementImage,
      getElementImageDefaultSize,
    } as unknown as HTMLCanvasElement;
    const el = {} as HTMLElement;

    expect(pass.syncElement(canvas, el)).toBe(true);
    expect(captureElementImage).toHaveBeenCalledWith(el);
    expect(close).toHaveBeenCalledTimes(1);
    expect(getElementImageDefaultSize).toHaveBeenCalledWith(el);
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
    expect(mock.texElementSubImage2D).toHaveBeenCalledWith(
      mock.gl.TEXTURE_2D,
      0,
      0,
      0,
      el,
      { width: 121, height: 48 },
    );
    expect(requestPaint).not.toHaveBeenCalled();
    expect(pass.hasTexture()).toBe(true);

    // Requests paint and returns false when getElementImageDefaultSize throws
    getElementImageDefaultSize.mockImplementationOnce(() => {
      throw new DOMException('No cached paint record for element', 'InvalidStateError');
    });
    expect(pass.syncElement(canvas, el)).toBe(false);
    expect(close).toHaveBeenCalledTimes(2);
    expect(requestPaint).toHaveBeenCalledTimes(1);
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
    expect(mock.uniform4f).toHaveBeenCalledWith(
      { name: 'u_rectNdc' },
      expect.closeTo(-0.0875, 5),
      expect.closeTo(-22 / 600, 5),
      expect.closeTo(0.0875, 5),
      expect.closeTo(22 / 600, 5),
    );

    // Custom anchorY aligns the exact reticle center (e.g. 14px from top of an 80px badge) on screenY
    pass.draw(
      { screenX: 400, screenY: 300, cssWidth: 100, cssHeight: 80, anchorY: 14 },
      800,
      600,
    );
    expect(mock.uniform4f).toHaveBeenLastCalledWith(
      { name: 'u_rectNdc' },
      expect.closeTo(-0.125, 5),
      expect.closeTo(-66 / 300, 5),
      expect.closeTo(0.125, 5),
      expect.closeTo(14 / 300, 5),
    );

    pass.onContextLost();
    expect(pass.hasTexture()).toBe(false);

    const restoredMock = createOverlayGlMock();
    pass.onContextRestored(restoredMock.gl);
    expect(pass.syncElement(fake.canvas, el)).toBe(true);
    expect(restoredMock.texImage2D).toHaveBeenCalledTimes(1);
    pass.destroy();
    expect(restoredMock.deleteTexture).toHaveBeenCalledTimes(1);
    expect(restoredMock.deleteProgram).toHaveBeenCalledTimes(1);
    expect(restoredMock.deleteVertexArray).toHaveBeenCalledTimes(1);
    expect(restoredMock.deleteBuffer).toHaveBeenCalledTimes(1);
  });

  it('handles missing APIs, zero dimensions, and texElementSubImage2D failures safely', () => {
    const mock = createOverlayGlMock();
    const pass = new HtmlOverlayPass(mock.gl);
    const el = {} as HTMLElement;

    // Missing captureElementImage on canvas
    expect(pass.syncElement({} as HTMLCanvasElement, el)).toBe(false);

    // Zero dimensions after capture
    const zeroCanvas = createFakeHtmlCanvas({ width: 0, height: 24 });
    expect(pass.syncElement(zeroCanvas.canvas, el)).toBe(false);
    expect(zeroCanvas.close).toHaveBeenCalledTimes(1);
    expect(mock.texImage2D).not.toHaveBeenCalled();

    // texElementSubImage2D error warns once and leaves hasTexture() false
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mock.texElementSubImage2D.mockImplementation(() => {
        throw new Error('copy failed');
      });
      const validCanvas = createFakeHtmlCanvas({ width: 80, height: 32 });
      expect(pass.syncElement(validCanvas.canvas, el)).toBe(false);
      expect(pass.syncElement(validCanvas.canvas, el)).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(pass.hasTexture()).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('MapRenderer HTML focus overlay integration', () => {
  it('syncs, draws after post-processing, handles context loss/restore, and destroys cleanly', () => {
    const harness = createRendererTestHarness({ width: 140, height: 44 });
    const renderer = new MapRenderer(harness.canvas, { initialStyle: FANTASY_PARCHMENT_STYLE });
    const el = {} as HTMLElement;

    // Render without overlay synced: only post-processing quad drawArrays runs
    renderer.renderFrame(16);
    const baselineDrawArrays = harness.drawArrays.mock.calls.length;
    expect(baselineDrawArrays).toBe(1);

    expect(renderer.syncHtmlFocusOverlay(el)).toBe(true);
    renderer.setHtmlFocusOverlay({ screenX: 400, screenY: 300, cssWidth: 70, cssHeight: 22 });

    renderer.renderFrame(32);
    expect(harness.drawArrays.mock.calls.length).toBe(baselineDrawArrays + 2);
    expect(harness.bindFramebuffer).toHaveBeenLastCalledWith(harness.gl.FRAMEBUFFER, null);
    expect(harness.enable).toHaveBeenLastCalledWith(harness.gl.BLEND);
    expect(harness.blendFunc).toHaveBeenLastCalledWith(
      harness.gl.SRC_ALPHA,
      harness.gl.ONE_MINUS_SRC_ALPHA,
    );

    // Clearing placement stops drawing the overlay quad
    renderer.setHtmlFocusOverlay(null);
    renderer.renderFrame(48);
    expect(harness.drawArrays.mock.calls.length).toBe(baselineDrawArrays + 3);

    // Context loss prevents syncing and clears texture state until restore + re-sync
    renderer.setHtmlFocusOverlay({ screenX: 400, screenY: 300, cssWidth: 70, cssHeight: 22 });
    for (const fn of harness.listeners.get('webglcontextlost') ?? []) {
      fn({ preventDefault: () => {} } as unknown as Event);
    }
    expect(renderer.syncHtmlFocusOverlay(el)).toBe(false);

    for (const fn of harness.listeners.get('webglcontextrestored') ?? []) {
      fn({} as Event);
    }
    // Not yet re-synced after context restore, so renderFrame does not draw the overlay
    const drawsBeforeResync = harness.drawArrays.mock.calls.length;
    renderer.renderFrame(64);
    expect(harness.drawArrays.mock.calls.length).toBe(drawsBeforeResync + 1);

    expect(renderer.syncHtmlFocusOverlay(el)).toBe(true);
    renderer.renderFrame(80);
    expect(harness.drawArrays.mock.calls.length).toBe(drawsBeforeResync + 3);

    renderer.destroy();
    expect(harness.deleteTexture).toHaveBeenCalled();
    expect(harness.deleteProgram).toHaveBeenCalled();
  });
});
