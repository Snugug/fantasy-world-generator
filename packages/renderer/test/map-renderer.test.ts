import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  MapRenderer,
  type MapStyleSpec,
  type ShaderDiagnostic,
} from '../src/index.js';

function createMockWebGL2() {
  let uploadedBuffers = 0;
  let drawArraysCalls = 0;
  let drawElementsCalls = 0;
  let uploadedTextures = 0;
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
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    FRAMEBUFFER: 0x8d40,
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
    texImage2D: () => {},
    texParameteri: () => {},
    activeTexture: () => {},
    deleteTexture: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    drawBuffers: () => {},
    deleteFramebuffer: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    enable: () => {},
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

  it('exports BUILT_IN_STYLES as public MapStyleSpec objects and clones active style defensively', () => {
    expect(BUILT_IN_STYLES).toEqual([FANTASY_PARCHMENT_STYLE, CLEAN_ATLAS_STYLE]);
    expect(FANTASY_PARCHMENT_STYLE.id).toBe('fantasy-parchment');
    expect(CLEAN_ATLAS_STYLE.id).toBe('clean-atlas');

    const mockGl = createMockWebGL2();
    const renderer = new MapRenderer(createFakeCanvas(mockGl), {
      initialStyle: FANTASY_PARCHMENT_STYLE,
    });

    expect(renderer.getStyle()).toEqual(FANTASY_PARCHMENT_STYLE);
    expect(renderer.getStyle()).not.toBe(FANTASY_PARCHMENT_STYLE);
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
