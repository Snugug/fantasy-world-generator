import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  FMG_BIOMES_STYLE,
  FMG_HEIGHTMAP_STYLE,
  getLayerShaderSource,
  MapRenderer,
  type MapStyleSpec,
  type ShaderDiagnostic,
} from '../src/index.js';

function createMockWebGL2() {
  let uploadedBuffers = 0;
  let drawArraysCalls = 0;
  let drawElementsCalls = 0;
  let uploadedTextures = 0;
  let createdRenderbuffers = 0;
  const texSizes: Array<[number, number]> = [];
  const stencilOps: Array<{ func?: [number, number, number]; op?: [number, number, number]; mask?: number; enabled?: boolean }> = [];
  const uniform1fValues = new Map<string, number>();
  const listeners = new Map<string, Array<(e: Event) => void>>();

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
    RGBA32F: 0x8814,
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
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    STENCIL_BUFFER_BIT: 0x0400,
    FRAMEBUFFER: 0x8d40,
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
    getShaderParameter: (s: { src: string }) => !s.src.includes('BAD_GLSL'),
    getShaderInfoLog: () => 'ERROR: 0:9: BAD_GLSL',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    useProgram: () => {},
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),
    uniform1f: (loc: { name: string } | null, v: number) => {
      if (loc) uniform1fValues.set(loc.name, v);
    },
    uniform1i: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniformMatrix4fv: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    createBuffer: () => {
      uploadedBuffers++;
      return {};
    },
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => {
      uploadedTextures++;
      return {};
    },
    bindTexture: () => {},
    texImage2D: (_target: number, _level: number, internalFormat: number, width: number, height: number) => {
      if (internalFormat === 0x8814) texSizes.push([width, height]);
    },
    texParameteri: () => {},
    activeTexture: () => {},
    deleteTexture: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    createRenderbuffer: () => {
      createdRenderbuffers++;
      return {};
    },
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferRenderbuffer: () => {},
    deleteRenderbuffer: () => {},
    drawBuffers: () => {},
    deleteFramebuffer: () => {},
    viewport: () => {},
    clearColor: () => {},
    clearStencil: () => {},
    clearBufferfv: () => {},
    clear: () => {},
    enable: (cap: number) => {
      if (cap === 0x0b90) stencilOps.push({ enabled: true });
    },
    disable: (cap: number) => {
      if (cap === 0x0b90) stencilOps.push({ enabled: false });
    },
    stencilFunc: (func: number, ref: number, mask: number) => {
      stencilOps.push({ func: [func, ref, mask] });
    },
    stencilOp: (fail: number, zfail: number, zpass: number) => {
      stencilOps.push({ op: [fail, zfail, zpass] });
    },
    stencilMask: (mask: number) => {
      stencilOps.push({ mask });
    },
    blendFunc: () => {},
    drawArrays: () => {
      drawArraysCalls++;
    },
    drawElements: () => {
      drawElementsCalls++;
    },
    get uploadedBuffers() {
      return uploadedBuffers;
    },
    get drawArraysCalls() {
      return drawArraysCalls;
    },
    get drawElementsCalls() {
      return drawElementsCalls;
    },
    get uploadedTextures() {
      return uploadedTextures;
    },
    get createdRenderbuffers() {
      return createdRenderbuffers;
    },
    texSizes,
    stencilOps,
    uniform1fValues,
    listeners,
  };
  return gl;
}

function createFakeCanvas(mockGl: ReturnType<typeof createMockWebGL2> | null) {
  return {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (!mockGl) return;
      const arr = mockGl.listeners.get(type) ?? [];
      arr.push(fn);
      mockGl.listeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => {
      if (!mockGl) return;
      const arr = mockGl.listeners.get(type) ?? [];
      mockGl.listeners.set(
        type,
        arr.filter((cb) => cb !== fn),
      );
    },
    getContext: () => mockGl,
  } as unknown as HTMLCanvasElement;
}

describe('Dogfooded MapStyleSpecs & Zero-Rebuild MapRenderer', () => {
  it('hot-swaps between Fantasy Parchment and Clean Atlas without re-uploading tile GPU buffers', () => {
    const mockGl = createMockWebGL2();
    const fakeCanvas = createFakeCanvas(mockGl);

    const requestedTiles: string[] = [];
    const renderer = new MapRenderer(fakeCanvas, {
      initialStyle: FANTASY_PARCHMENT_STYLE,
      onRequestTile: (coord) => requestedTiles.push(`${coord.z}/${coord.x}/${coord.y}`),
    });

    renderer.uploadTile({
      coord: { z: 2, x: 2, y: 1 },
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: {
        polities: {
          vertices: new Float32Array([0, 0, 1, 1, 0, 0, 100, 0, 1, 1, 0, 0, 0, 100, 1, 1, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
      lines: {},
      symbols: {},
    });

    const buffersAfterUpload = mockGl.uploadedBuffers;
    renderer.renderFrame(16);

    // Hot-swap entire theme: zero additional VBO uploads!
    const diagnostics = renderer.setStyle(CLEAN_ATLAS_STYLE);
    expect(diagnostics).toEqual([]);
    renderer.renderFrame(32);
    expect(mockGl.uploadedBuffers).toBe(buffersAfterUpload);

    // Inject broken custom shader on one layer: reports diagnostic without throwing
    const brokenStyle = {
      ...CLEAN_ATLAS_STYLE,
      layers: CLEAN_ATLAS_STYLE.layers.map((l, i) =>
        i === 0 ? { ...l, fragmentShader: '#version 300 es\nvoid main() { BAD_GLSL; }' } : l,
      ),
    };
    const brokenDiag = renderer.setStyle(brokenStyle);
    expect(brokenDiag.length).toBe(1);
    expect(() => renderer.renderFrame(48)).not.toThrow();

    renderer.destroy();
  });

  it('exports all 4 FMG BUILT_IN_STYLES, introspects shaders via getLayerShaderSource, and executes hardware stencil modes', () => {
    expect(BUILT_IN_STYLES).toEqual([
      CLEAN_ATLAS_STYLE,
      FANTASY_PARCHMENT_STYLE,
      FMG_HEIGHTMAP_STYLE,
      FMG_BIOMES_STYLE,
    ]);
    expect(CLEAN_ATLAS_STYLE.id).toBe('clean-atlas');
    expect(FANTASY_PARCHMENT_STYLE.id).toBe('fantasy-parchment');
    expect(FMG_HEIGHTMAP_STYLE.id).toBe('fmg-heightmap');
    expect(FMG_BIOMES_STYLE.id).toBe('fmg-biomes');

    // Verify getLayerShaderSource returns layer + postProcess GLSL and null on missing IDs
    const terrainSrc = getLayerShaderSource(CLEAN_ATLAS_STYLE, 'terrain');
    expect(terrainSrc?.kind).toBe('layer');
    expect(terrainSrc?.vertex).toContain('textureSize');
    expect(terrainSrc?.fragment).toContain('outColor');

    const riversSrc = getLayerShaderSource(CLEAN_ATLAS_STYLE, 'rivers');
    expect(riversSrc?.kind).toBe('layer');
    expect(riversSrc?.vertex).toContain('u_taperByScalarA');

    const postId = CLEAN_ATLAS_STYLE.postProcess?.[0]?.id ?? 'fmg-coastal-shelf';
    const postSrc = getLayerShaderSource(CLEAN_ATLAS_STYLE, postId);
    expect(postSrc?.kind).toBe('postProcess');
    expect(postSrc?.fragment).toContain('u_sceneAuxTex');
    expect(getLayerShaderSource(CLEAN_ATLAS_STYLE, 'non-existent-layer')).toBeNull();

    const mockGl = createMockWebGL2();
    const diags: ShaderDiagnostic[][] = [];
    const renderer = new MapRenderer(createFakeCanvas(mockGl), {
      initialStyle: FANTASY_PARCHMENT_STYLE,
      onShaderDiagnostics: (d) => diags.push(d),
    });

    expect(renderer.getStyle()).toEqual(FANTASY_PARCHMENT_STYLE);
    expect(renderer.getStyle()).not.toBe(FANTASY_PARCHMENT_STYLE);

    // Compile all 4 built-in styles with zero fallback diagnostics
    for (const style of BUILT_IN_STYLES) {
      expect(renderer.setStyle(style)).toEqual([]);
    }

    // Upload both 66x66 fixture and 130x130 high-res terrain tile
    const vis = renderer.camera.visibleTiles(16)[0]!;
    renderer.uploadTile({
      coord: { z: 2, x: 0, y: 0 },
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: {},
      lines: {},
      symbols: {},
    });
    renderer.uploadTile({
      coord: vis,
      terrainField: new Float32Array(130 * 130 * 4),
      polygons: {
        landmass: {
          vertices: new Float32Array([0, 0, 1, 1, 0, 0, 100, 0, 1, 1, 0, 0, 0, 100, 1, 1, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
        lakes: {
          vertices: new Float32Array([0, 0, 1, 2, 0, 0, 50, 0, 1, 2, 0, 0, 0, 50, 1, 2, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
      lines: {},
      symbols: {},
    });
    expect(mockGl.texSizes).toEqual([
      [66, 66],
      [130, 130],
    ]);

    renderer.setStyle(CLEAN_ATLAS_STYLE);
    renderer.renderFrame(16);

    // Verify MRT DEPTH24_STENCIL8 renderbuffer and write-mask / test-mask / clear-mask stencil ops ran
    expect(mockGl.createdRenderbuffers).toBeGreaterThanOrEqual(1);
    expect(mockGl.stencilOps.some((s) => s.func?.[0] === mockGl.ALWAYS && s.func?.[1] === 1)).toBe(true);
    expect(mockGl.stencilOps.some((s) => s.func?.[0] === mockGl.EQUAL && s.func?.[1] === 1)).toBe(true);
    expect(mockGl.stencilOps.some((s) => s.func?.[0] === mockGl.ALWAYS && s.func?.[1] === 0)).toBe(true);

    renderer.destroy();
  });

  it('handles layer visibility, clamped opacity, glyph atlas symbols, multi-pass post-process, tile clearing, and context recovery', () => {
    expect(() => new MapRenderer(createFakeCanvas(null), { initialStyle: CLEAN_ATLAS_STYLE })).toThrow(/WebGL2/);

    const mockGl = createMockWebGL2();
    const fakeCanvas = createFakeCanvas(mockGl);
    const requested: string[] = [];
    const diagEvents: ShaderDiagnostic[][] = [];

    const multiPostStyle: MapStyleSpec = {
      ...FANTASY_PARCHMENT_STYLE,
      postProcess: [
        ...FANTASY_PARCHMENT_STYLE.postProcess!,
        {
          id: 'second-pass',
          enabled: true,
          uniforms: { u_exposure: 1.0 },
          fragmentShader: `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
in vec2 v_uv;
out vec4 fragColor;
void main() { fragColor = texture(u_sceneColorTex, v_uv); }`,
        },
      ],
    };

    const renderer = new MapRenderer(fakeCanvas, {
      initialStyle: multiPostStyle,
      onRequestTile: (c) => requested.push(`${c.z}/${c.x}/${c.y}`),
      onShaderDiagnostics: (d) => diagEvents.push(d),
    });
    expect(diagEvents).toEqual([[]]);

    const visibleCoord = renderer.camera.visibleTiles(16)[0]!;
    renderer.uploadGlyphAtlas({
      width: 16,
      height: 16,
      alphaTexels: new Uint8Array(16 * 16),
    });
    renderer.uploadTile({
      coord: visibleCoord,
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: { empty: { vertices: new Float32Array(0), indices: new Uint32Array(0) } },
      lines: {
        rivers: {
          vertices: new Float32Array(3 * 10),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
      symbols: {
        labels: {
          vertices: new Float32Array(3 * 10),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
    });

    renderer.setLayerOpacity('rivers', 2.5);
    expect(renderer.getStyle().layers.find((l) => l.id === 'rivers')?.opacity).toBe(1);
    renderer.setLayerOpacity('rivers', -0.4);
    expect(renderer.getStyle().layers.find((l) => l.id === 'rivers')?.opacity).toBe(0);
    renderer.setLayerVisibility('labels', false);
    expect(renderer.getStyle().layers.find((l) => l.id === 'labels')?.visible).toBe(false);
    renderer.setLayerVisibility('labels', true);

    const drawsBefore = mockGl.drawElementsCalls;
    renderer.renderFrame(64);
    expect(mockGl.drawElementsCalls).toBeGreaterThan(drawsBefore);

    // Pending missing tiles should not re-request until clearTiles()
    const countAfterFirstFrame = requested.length;
    renderer.renderFrame(80);
    expect(requested.length).toBe(countAfterFirstFrame);

    // Simulate WebGL context loss and restoration
    let prevented = false;
    for (const fn of mockGl.listeners.get('webglcontextlost') ?? []) {
      fn({ preventDefault: () => { prevented = true; } } as unknown as Event);
    }
    expect(prevented).toBe(true);
    const drawsDuringLoss = mockGl.drawArraysCalls;
    renderer.renderFrame(96);
    expect(mockGl.drawArraysCalls).toBe(drawsDuringLoss);

    for (const fn of mockGl.listeners.get('webglcontextrestored') ?? []) {
      fn({} as Event);
    }
    renderer.renderFrame(112);
    expect(mockGl.drawArraysCalls).toBeGreaterThan(drawsDuringLoss);

    renderer.clearTiles();
    renderer.renderFrame(128);
    expect(requested.length).toBeGreaterThan(countAfterFirstFrame);

    renderer.destroy();
    expect(mockGl.listeners.get('webglcontextlost')?.length ?? 0).toBe(0);
  });
});
