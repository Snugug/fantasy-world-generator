import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CITY_POLYGON_FRAGMENT_GLSL,
  CITY_POLYGON_VERTEX_GLSL,
  COASTAL_SHELF_FRAG,
  LINE_DEFAULT_FRAGMENT_GLSL,
  LINE_VERTEX_GLSL,
  mapRendererApplyStencilMode,
  mapRendererEnsureMrtFramebuffer,
  mapRendererResolveMrtFramebuffer,
  PARCHMENT_GRAIN_POSTPROCESS_FRAG,
  PARCHMENT_TERRAIN_FRAG,
  POLYGON_DEFAULT_FRAGMENT_GLSL,
  RELIEF_HILLSHADE_FRAG,
  RIVER_BAR_FRAGMENT_GLSL,
  RIVER_WATER_FRAGMENT_GLSL,
  RIVER_WATER_VERTEX_GLSL,
  SYMBOL_DEFAULT_FRAGMENT_GLSL,
  type MapRenderer,
} from '../src/index.js';
import {
  validateWebGL2DrawBuffers,
  WEBGL2_CONSTANTS,
  WEBGL2_CORE_NOOPS,
} from './helpers/mock-webgl2.js';

interface BlitRecord {
  readFbo: unknown;
  drawFbo: unknown;
  readBuf: number;
  drawBufs: number[];
  rect: [number, number, number, number, number, number, number, number];
  filter: number;
}

function validateReadBuffer(boundReadFbo: unknown, buf: number): void {
  const { BACK, NONE, COLOR_ATTACHMENT0, COLOR_ATTACHMENT1 } = WEBGL2_CONSTANTS;
  if (boundReadFbo === null) {
    if (buf !== BACK && buf !== NONE) {
      throw new Error(`GL_INVALID_OPERATION: readBuffer invalid on default framebuffer: 0x${buf.toString(16)}`);
    }
  } else if (buf !== NONE && buf !== COLOR_ATTACHMENT0 && buf !== COLOR_ATTACHMENT1) {
    throw new Error(`GL_INVALID_OPERATION: readBuffer invalid attachment 0x${buf.toString(16)}`);
  }
}

interface MsaaMockState {
  boundReadFbo: unknown;
  boundDrawFbo: unknown;
  fboReadBuf: Map<unknown, number>;
  fboDrawBufs: Map<unknown, number[]>;
  blits: BlitRecord[];
}

function bindFboTarget(state: MsaaMockState, target: number, fbo: unknown): void {
  const { FRAMEBUFFER, READ_FRAMEBUFFER, DRAW_FRAMEBUFFER } = WEBGL2_CONSTANTS;
  if (target === FRAMEBUFFER) {
    state.boundReadFbo = fbo;
    state.boundDrawFbo = fbo;
  } else if (target === READ_FRAMEBUFFER) {
    state.boundReadFbo = fbo;
  } else if (target === DRAW_FRAMEBUFFER) {
    state.boundDrawFbo = fbo;
  } else {
    throw new Error(`GL_INVALID_ENUM: bindFramebuffer target 0x${target.toString(16)}`);
  }
}

function recordValidatedBlit(
  state: MsaaMockState,
  rect: [number, number, number, number, number, number, number, number],
  filter: number,
): void {
  const { COLOR_ATTACHMENT0 } = WEBGL2_CONSTANTS;
  const [sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1] = rect;
  if (!state.boundReadFbo || !state.boundDrawFbo || state.boundReadFbo === state.boundDrawFbo) {
    throw new Error('GL_INVALID_OPERATION: blitFramebuffer requires distinct read and draw FBOs');
  }
  if (sx0 !== dx0 || sy0 !== dy0 || sx1 !== dx1 || sy1 !== dy1) {
    throw new Error('GL_INVALID_OPERATION: MSAA blitFramebuffer requires identical src and dst rects');
  }
  state.blits.push({
    readFbo: state.boundReadFbo,
    drawFbo: state.boundDrawFbo,
    readBuf: state.fboReadBuf.get(state.boundReadFbo) ?? COLOR_ATTACHMENT0,
    drawBufs: [...(state.fboDrawBufs.get(state.boundDrawFbo) ?? [COLOR_ATTACHMENT0])],
    rect,
    filter,
  });
}

function createMsaaMrtHarness() {
  const { MAX_SAMPLES, FRAMEBUFFER_COMPLETE } = WEBGL2_CONSTANTS;
  const msaaCalls: Array<{ samples: number; format: number }> = [];
  const texInternalFormats: number[] = [];
  const drawBufferCalls: number[][] = [];
  const state: MsaaMockState = {
    boundReadFbo: null,
    boundDrawFbo: null,
    fboReadBuf: new Map(),
    fboDrawBufs: new Map(),
    blits: [],
  };

  const mockGl = {
    ...WEBGL2_CONSTANTS,
    ...WEBGL2_CORE_NOOPS,
    getParameter: (p: number) => (p === MAX_SAMPLES ? 8 : 0),
    texImage2D: (_t: number, _lvl: number, internalFormat: number) => {
      texInternalFormats.push(internalFormat);
    },
    bindFramebuffer: (target: number, fbo: unknown) => bindFboTarget(state, target, fbo),
    renderbufferStorageMultisample: (_t: number, samples: number, format: number) => {
      msaaCalls.push({ samples, format });
    },
    drawBuffers: (bufs: number[]) => {
      validateWebGL2DrawBuffers(state.boundDrawFbo, bufs);
      const copy = [...bufs];
      drawBufferCalls.push(copy);
      state.fboDrawBufs.set(state.boundDrawFbo, copy);
    },
    readBuffer: (buf: number) => {
      validateReadBuffer(state.boundReadFbo, buf);
      state.fboReadBuf.set(state.boundReadFbo, buf);
    },
    blitFramebuffer: (
      sx0: number, sy0: number, sx1: number, sy1: number,
      dx0: number, dy0: number, dx1: number, dy1: number,
      _mask: number, filter: number,
    ) => recordValidatedBlit(state, [sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1], filter),
    checkFramebufferStatus: () => FRAMEBUFFER_COMPLETE,
  };

  return {
    mockGl,
    msaaCalls,
    texInternalFormats,
    drawBufferCalls,
    blits: state.blits,
    fboReadBuf: state.fboReadBuf,
    fboDrawBufs: state.fboDrawBufs,
    getBoundFbos: () => ({ read: state.boundReadFbo, draw: state.boundDrawFbo }),
  };
}

function createMockMrtRenderer(gl: unknown): MapRenderer {
  return {
    mrtMsaaFbo: null,
    mrtMsaaColorRb: null,
    mrtMsaaAuxRb: null,
    mrtMsaaDepthStencilRb: null,
    mrtMsaaSamples: 0,
    mrtFbo: null,
    mrtColorTex: null,
    mrtAuxTex: null,
    mrtDepthStencilRb: null,
    pingPongFbo: null,
    pingPongColorTex: null,
    mrtWidth: 0,
    mrtHeight: 0,
    gl,
  } as unknown as MapRenderer;
}

describe('Wave 2B WebGL2 MRT, MSAA, stencil, salinity & world-space shader contracts', () => {
  it('enforces semantic 4-channel MRT aux, salinity contrast (>= 0.12), opacity 1.0 lakes, and stencil bit-1 across ALL 4 themes', () => {
    expect(BUILT_IN_STYLES).toHaveLength(4);
    for (const style of BUILT_IN_STYLES) {
      const ocean = style.layers.find((l) => l.id === 'map-ocean');
      const landmass = style.layers.find((l) => l.id === 'landmass');
      const lakes = style.layers.find((l) => l.id === 'lakes');
      const rivers = style.layers.find((l) => l.id === 'rivers');
      const riverWater = style.layers.find((l) => l.id === 'river-water');
      const waterfalls = style.layers.find((l) => l.id === 'waterfalls');
      const coastlines = style.layers.find((l) => l.id === 'coastlines');

      expect(ocean?.uniforms?.u_writeOceanAux, `${style.id} map-ocean`).toBe(1);
      expect(landmass?.uniforms?.u_writeLandAux, `${style.id} landmass`).toBe(1);

      expect(lakes?.opacity, `${style.id} lakes opacity`).toBe(1.0);
      expect(lakes?.uniforms?.u_useLakeSalinity, `${style.id} lakes salinity`).toBe(1);
      const fresh = lakes?.uniforms?.u_fillColor as number[];
      const salt = lakes?.uniforms?.u_saltLakeColor as number[];
      expect(fresh).toBeDefined();
      expect(salt).toBeDefined();
      const rgbDist = Math.hypot(fresh[0]! - salt[0]!, fresh[1]! - salt[1]!, fresh[2]! - salt[2]!);
      expect(rgbDist, `${style.id} freshwater vs saltwater ΔRGB`).toBeGreaterThanOrEqual(0.12);

      expect(rivers?.stencilMode, `${style.id} rivers stencil`).toBe('write-water-mask');
      expect(riverWater?.stencilMode, `${style.id} river-water stencil`).toBe('write-water-mask');
      expect(waterfalls?.stencilMode, `${style.id} waterfalls stencil`).toBe('test-water-mask');
      expect(rivers?.uniforms?.u_saltLakeColor, `${style.id} rivers saltLakeColor`).toBeDefined();
      expect(riverWater?.uniforms?.u_saltLakeColor, `${style.id} river-water saltLakeColor`).toBeDefined();

      expect(coastlines?.uniforms?.u_protectCoastAux, `${style.id} coastlines protect`).toBe(1);
      expect(coastlines?.uniforms?.u_saltCoastColor, `${style.id} coastlines saltCoastColor`).toBeDefined();
    }
  });

  it('gates COASTAL_SHELF_FRAG and PARCHMENT_GRAIN_POSTPROCESS_FRAG strictly on aux.a > 0.5 && aux.r > 0.5 with zero bgMatch hack', () => {
    expect(COASTAL_SHELF_FRAG).toContain('aux.a > 0.5 && aux.r > 0.5');
    expect(COASTAL_SHELF_FRAG).not.toContain('bgMatch');
    expect(PARCHMENT_GRAIN_POSTPROCESS_FRAG).toContain('aux.a > 0.5 && aux.r > 0.5');
    expect(PARCHMENT_GRAIN_POSTPROCESS_FRAG).not.toContain('bgMatch');

    // Polygon, river-water, and river-line shaders write the semantic 4-channel aux contract.
    expect(POLYGON_DEFAULT_FRAGMENT_GLSL).toContain('u_writeOceanAux');
    expect(POLYGON_DEFAULT_FRAGMENT_GLSL).toContain('u_useLakeSalinity');
    expect(RIVER_WATER_FRAGMENT_GLSL).toContain('outAux = vec4(0.0, 0.0, 0.0, 1.0);');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('alpha >= 0.5 ? vec4(0.0, 0.0, 0.0, 1.0)');
  });

  it('uses continuous wrapped world-space coordinates (no tile-local v_tilePos) and steepness-gated hillshade', () => {
    expect(RIVER_WATER_VERTEX_GLSL).toContain('v_worldWaterPos');
    expect(RIVER_WATER_VERTEX_GLSL).not.toContain('v_tilePos');
    expect(RIVER_WATER_FRAGMENT_GLSL).toContain('fwidth(v_worldWaterPos)');
    expect(RIVER_WATER_FRAGMENT_GLSL).not.toContain('v_tilePos');
    expect(RIVER_BAR_FRAGMENT_GLSL).toContain('v_worldWaterPos');
    expect(RIVER_BAR_FRAGMENT_GLSL).not.toContain('v_tilePos');
    expect(CITY_POLYGON_VERTEX_GLSL).toContain('v_worldPos');
    expect(CITY_POLYGON_VERTEX_GLSL).not.toContain('v_tilePos');
    expect(CITY_POLYGON_FRAGMENT_GLSL).toContain('v_worldPos');
    expect(CITY_POLYGON_FRAGMENT_GLSL).not.toContain('v_tilePos');

    expect(RELIEF_HILLSHADE_FRAG).toContain('smoothstep(0.08, 0.35, slope)');
    expect(PARCHMENT_TERRAIN_FRAG).toContain('smoothstep(0.08, 0.35, slope)');
    expect(LINE_VERTEX_GLSL).toContain('v_aaBand');
    expect(SYMBOL_DEFAULT_FRAGMENT_GLSL).toContain('nc == 73');
  });

  it('configures GPU stencil bit-0 / bit-1 water masking accurately', () => {
    const calls: Array<{ fn: string; args: number[] }> = [];
    const mockSelf = {
      gl: {
        STENCIL_TEST: 0x0b90,
        ALWAYS: 0x0207,
        EQUAL: 0x0202,
        KEEP: 0x1e00,
        REPLACE: 0x1e01,
        enable: (c: number) => calls.push({ fn: 'enable', args: [c] }),
        disable: (c: number) => calls.push({ fn: 'disable', args: [c] }),
        stencilFunc: (f: number, r: number, m: number) => calls.push({ fn: 'stencilFunc', args: [f, r, m] }),
        stencilOp: (a: number, b: number, c: number) => calls.push({ fn: 'stencilOp', args: [a, b, c] }),
        stencilMask: (m: number) => calls.push({ fn: 'stencilMask', args: [m] }),
      },
    } as unknown as MapRenderer;

    mapRendererApplyStencilMode(mockSelf, 'write-water-mask');
    expect(calls.find((c) => c.fn === 'stencilFunc')?.args).toEqual([0x0202, 0x03, 0x01]);
    expect(calls.find((c) => c.fn === 'stencilMask')?.args).toEqual([0x02]);

    calls.length = 0;
    mapRendererApplyStencilMode(mockSelf, 'test-water-mask');
    expect(calls.find((c) => c.fn === 'stencilFunc')?.args).toEqual([0x0202, 0x03, 0x03]);
    expect(calls.find((c) => c.fn === 'stencilMask')?.args).toEqual([0x00]);

    calls.length = 0;
    mapRendererApplyStencilMode(mockSelf, 'test-mask');
    expect(calls.find((c) => c.fn === 'stencilFunc')?.args).toEqual([0x0202, 0x01, 0x01]);
  });

  it('allocates 4x MSAA MRT renderbuffers when MAX_SAMPLES >= 4 and resolves both attachments per WebGL2 drawBuffers spec', () => {
    const { NONE, FRAMEBUFFER, DRAW_FRAMEBUFFER, COLOR_ATTACHMENT0, COLOR_ATTACHMENT1, RGBA8 } =
      WEBGL2_CONSTANTS;
    const {
      mockGl,
      msaaCalls,
      texInternalFormats,
      drawBufferCalls,
      blits,
      fboReadBuf,
      fboDrawBufs,
      getBoundFbos,
    } = createMsaaMrtHarness();
    const mockSelf = createMockMrtRenderer(mockGl);

    mapRendererEnsureMrtFramebuffer(mockSelf, 640, 480);
    expect(mockSelf.mrtMsaaFbo).not.toBeNull();
    expect(mockSelf.mrtMsaaSamples).toBe(4);
    expect(msaaCalls).toHaveLength(3);
    expect(msaaCalls.every((c) => c.samples === 4)).toBe(true);
    // Resolve textures use sized RGBA8 matching MSAA renderbufferStorageMultisample color attachments.
    expect(texInternalFormats).toEqual([RGBA8, RGBA8, RGBA8]);

    // Sanity-check that our strict WebGL2 validator rejects the illegal `[COLOR_ATTACHMENT1]` call.
    mockGl.bindFramebuffer(DRAW_FRAMEBUFFER, mockSelf.mrtFbo);
    expect(() => mockGl.drawBuffers([COLOR_ATTACHMENT1])).toThrow(/GL_INVALID_OPERATION/);
    mockGl.bindFramebuffer(FRAMEBUFFER, null);

    drawBufferCalls.length = 0;
    mapRendererResolveMrtFramebuffer(mockSelf, 640, 480);

    // Must perform two distinct blits: color -> slot 0 only, aux -> slot 1 only (never overwriting color).
    expect(blits).toHaveLength(2);
    expect(blits[0]).toEqual({
      readFbo: mockSelf.mrtMsaaFbo,
      drawFbo: mockSelf.mrtFbo,
      readBuf: COLOR_ATTACHMENT0,
      drawBufs: [COLOR_ATTACHMENT0, NONE],
      rect: [0, 0, 640, 480, 0, 0, 640, 480],
      filter: mockGl.NEAREST,
    });
    expect(blits[1]).toEqual({
      readFbo: mockSelf.mrtMsaaFbo,
      drawFbo: mockSelf.mrtFbo,
      readBuf: COLOR_ATTACHMENT1,
      drawBufs: [NONE, COLOR_ATTACHMENT1],
      rect: [0, 0, 640, 480, 0, 0, 640, 480],
      filter: mockGl.NEAREST,
    });

    // Must cleanly restore readBuffer, drawBuffers, and unbind both FBO targets after resolve.
    expect(fboReadBuf.get(mockSelf.mrtMsaaFbo)).toBe(COLOR_ATTACHMENT0);
    expect(fboDrawBufs.get(mockSelf.mrtFbo)).toEqual([COLOR_ATTACHMENT0, COLOR_ATTACHMENT1]);
    expect(getBoundFbos()).toEqual({ read: null, draw: null });
  });
});
