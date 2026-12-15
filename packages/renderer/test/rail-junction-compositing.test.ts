import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CITY_LINE_FRAGMENT_GLSL,
  CLEAN_ATLAS_STYLE,
  LINE_DEFAULT_FRAGMENT_GLSL,
  LINE_VERTEX_GLSL,
  MapRenderer,
} from '../src/index.js';

function createPassTrackingGl() {
  const events: Array<{ layer: string; roadPass: number }> = [];
  let activeProg: { tag: string } | null = null;
  let currentRoadPass = 0;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x0004,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    NONE: 0x0000,
    BACK: 0x0405,
    RGBA32F: 0x8814,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    R8: 0x8229,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    BLEND: 0x0be2,
    STENCIL_TEST: 0x0b90,
    SCISSOR_TEST: 0x0c11,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ONE: 1,
    COLOR_BUFFER_BIT: 0x4000,
    STENCIL_BUFFER_BIT: 0x0400,
    FRAMEBUFFER: 0x8d40,
    READ_FRAMEBUFFER: 0x8ca8,
    DRAW_FRAMEBUFFER: 0x8ca9,
    RENDERBUFFER: 0x8d41,
    DEPTH24_STENCIL8: 0x88f0,
    DEPTH_STENCIL_ATTACHMENT: 0x821a,
    ALWAYS: 0x0207,
    EQUAL: 0x0202,
    KEEP: 0x1e00,
    REPLACE: 0x1e01,
    COLOR: 0x1800,
    COLOR_ATTACHMENT0: 0x8ce0,
    COLOR_ATTACHMENT1: 0x8ce1,
    UNPACK_ALIGNMENT: 0x0cf5,
    getExtension: () => ({}),
    pixelStorei: () => {},
    createShader: () => ({ src: '' }),
    shaderSource: (s: { src: string }, src: string) => {
      s.src = src;
    },
    compileShader: () => {},
    getShaderParameter: (s: { src: string }) => s.src.trimStart().startsWith('#version 300 es'),
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({ tag: '', shaders: [] as Array<{ src: string }> }),
    attachShader: (p: { tag: string; shaders: Array<{ src: string }> }, s: { src: string }) => {
      p.shaders.push(s);
    },
    linkProgram: (p: { tag: string; shaders: Array<{ src: string }> }) => {
      const fs = p.shaders[1]?.src ?? '';
      p.tag = fs.includes('getStylePalette') ? 'city-line' : fs.includes('isRail') ? 'default-line' : 'other';
    },
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    useProgram: (p: { tag: string } | null) => {
      activeProg = p;
    },
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    uniform1i: () => {},
    uniform1f: (loc: { name: string } | null, value: number) => {
      if (loc?.name === 'u_roadPass') currentRoadPass = value;
    },
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniformMatrix4fv: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    activeTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    deleteTexture: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    deleteFramebuffer: () => {},
    createRenderbuffer: () => ({}),
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    renderbufferStorageMultisample: () => {},
    deleteRenderbuffer: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    drawBuffers: () => {},
    blitFramebuffer: () => {},
    viewport: () => {},
    scissor: () => {},
    clearColor: () => {},
    clearStencil: () => {},
    stencilMask: () => {},
    stencilFunc: () => {},
    stencilOp: () => {},
    clear: () => {},
    clearBufferfv: () => {},
    enable: () => {},
    disable: () => {},
    blendFunc: () => {},
    blendFuncSeparate: () => {},
    drawArrays: () => {},
    drawElements: () => {
      if (activeProg && (activeProg.tag === 'city-line' || activeProg.tag === 'default-line')) {
        events.push({ layer: activeProg.tag, roadPass: currentRoadPass });
      }
    },
    getParameter: () => 4,
    MAX_SAMPLES: 0x8d57,
  };

  const canvas = {
    width: 512,
    height: 512,
    clientWidth: 512,
    clientHeight: 512,
    getContext: (id: string) => (id === 'webgl2' ? gl : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  return { canvas, events };
}

describe('systemic rail junction multi-pass compositing', () => {
  it.each(BUILT_IN_STYLES.map((s) => [s.id, s] as const))(
    '%s places city-rail-tracks immediately after routes and immediately before rails',
    (_id, style) => {
      const ids = style.layers.map((l) => l.id);
      const routesIdx = ids.indexOf('routes');
      const cityRailIdx = ids.indexOf('city-rail-tracks');
      const railsIdx = ids.indexOf('rails');
      expect(routesIdx).toBeGreaterThanOrEqual(0);
      expect(cityRailIdx).toBe(routesIdx + 1);
      expect(railsIdx).toBe(cityRailIdx + 1);
    },
  );

  it('composites city-rail-tracks and rails in synchronized 3-pass ballast -> sleepers -> steel rails order', () => {
    const { canvas, events } = createPassTrackingGl();
    const renderer = new MapRenderer(canvas, { initialStyle: CLEAN_ATLAS_STYLE });
    renderer.setLayerVisibility('city-rail-tracks', true);
    renderer.setLayerVisibility('rails', true);
    renderer.camera.centerAt(4, 46, 17);
    const vis = renderer.camera.visibleTiles(20);
    const lineBuf = {
      vertices: new Float32Array(10 * 4),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    };
    renderer.uploadTile({
      coord: vis[0]!,
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: {},
      lines: { 'city-rail-tracks': lineBuf, rails: lineBuf },
      symbols: {},
    });
    events.length = 0;
    renderer.renderFrame(16);

    // Synchronized pass order: Pass 4 (ballast/decks) across BOTH city & macro rail,
    // then Pass 5 (sleepers) across BOTH, then Pass 6 (steel running rails & buffer stops) across BOTH.
    expect(events).toEqual([
      { layer: 'city-line', roadPass: 4 },
      { layer: 'default-line', roadPass: 4 },
      { layer: 'city-line', roadPass: 5 },
      { layer: 'default-line', roadPass: 5 },
      { layer: 'city-line', roadPass: 6 },
      { layer: 'default-line', roadPass: 6 },
    ]);
  });

  it('implements disjoint ballast, sleepers, and steel-rail passes plus bridge gauge invariance and single-track open lines in shaders', () => {
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('railPassBallast');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('railPassSleepers');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('railPassRails');
    // Dead-end buffer stop (40), overlap switch rails (41), switch timbers (42), check rails (43)
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('lineKind == 40');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('lineKind == 41');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('lineKind == 42');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('lineKind == 43');
    // Street over-bridges over rail must always be 100% opaque on their decks/parapets (no ghosted rails)
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('alpha = bridge ? 1.0');

    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('railPassBallast');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('railPassSleepers');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('railPassRails');
    // Bridge gauge invariance: rescale absY by 1.38 when v_tunnel.x > 4.5
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('absY * 1.38');
    // Single-track open line support (-3 plain / 6 bridge)
    expect(LINE_VERTEX_GLSL).toContain('isSingleTrack');
  });
});
