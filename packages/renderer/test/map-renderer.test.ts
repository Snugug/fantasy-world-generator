// Expected values come from the design specs, not from the code:
// - 2026-11-13 viewport design: tile buffers depend only on the data, so changing style uploads
//   nothing new; a broken custom shader is reported and replaced for that layer only; the
//   renderer recovers from a lost WebGL context.
// - 2026-11-20 city tile design, sections 3.1 and 3.4: no 'settlements' layer, the order city
//   layers are drawn in, tiles requested up to zoom 20.
// WebGL cannot run in Node, so a hand-written stand-in for the driver is used. It checks only that
// a shader starts with the version line, has balanced brackets, and that every fragment input has
// a matching vertex output. Real compilation is checked in the browser tests.
// If a test fails, fix the code or change the spec first. Do not edit a value to match the output.
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  extrudeClosedRingStroke,
  FANTASY_PARCHMENT_STYLE,
  MapRenderer,
  triangulateSimpleRing,
} from '../src/index.js';

function createMockWebGL2() {
  let uploadedBuffers = 0;
  let drawArraysCalls = 0;
  let linkedPrograms = 0;
  const roadPassValues: number[] = [];
  const uniformWrites: Array<{ prog: unknown; name: string; value: number | number[] }> = [];
  let activeProgram: unknown = null;
  let lastProgramSrc = '';
  const drawEvents: Array<{ op: 'arrays' | 'elements'; programSrc: string }> = [];
  const listeners = new Map<string, Array<(e: Event) => void>>();
  let boundDrawFbo: unknown = null;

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
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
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
    getShaderParameter: (s: { src: string }) => {
      if (s.src.includes('BAD_GLSL') || !s.src.trimStart().startsWith('#version 300 es')) return false;
      let braces = 0;
      let parens = 0;
      for (const ch of s.src) {
        if (ch === '{') braces++;
        else if (ch === '}') braces--;
        else if (ch === '(') parens++;
        else if (ch === ')') parens--;
        if (braces < 0 || parens < 0) return false;
      }
      return braces === 0 && parens === 0;
    },
    getShaderInfoLog: () => 'ERROR: 0:9: BAD_GLSL',
    deleteShader: () => {},
    createProgram: () => ({ shaders: [] as Array<{ src: string }> }),
    attachShader: (prog: { shaders: Array<{ src: string }> }, sh: { src: string }) => {
      prog.shaders.push(sh);
    },
    linkProgram: () => {
      linkedPrograms++;
    },
    getProgramParameter: (prog: { shaders: Array<{ src: string }> }) => {
      if (!prog.shaders.every((sh) => gl.getShaderParameter(sh))) return false;
      if (prog.shaders.length !== 2) return true;
      const [vs, fs] = prog.shaders;
      const vertOuts = new Map<string, string>();
      for (const m of vs!.src.matchAll(/^\s*out\s+(\w+)\s+(\w+)\s*;/gm)) {
        vertOuts.set(m[2]!, m[1]!);
      }
      for (const m of fs!.src.matchAll(/^\s*in\s+(\w+)\s+(\w+)\s*;/gm)) {
        if (vertOuts.get(m[2]!) !== m[1]!) return false;
      }
      return true;
    },
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    useProgram: (prog: unknown) => {
      activeProgram = prog;
      lastProgramSrc = ((prog as { shaders?: Array<{ src: string }> } | null)?.shaders ?? [])
        .map((s) => s.src)
        .join('\n');
    },
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),
    uniform1f: (loc: { name?: string } | null, value: number) => {
      if (loc?.name) uniformWrites.push({ prog: activeProgram, name: loc.name, value });
      if (loc?.name === 'u_roadPass') roadPassValues.push(value);
    },
    uniform1i: () => {},
    uniform2f: (loc: { name?: string } | null, x: number, y: number) => {
      if (loc?.name) uniformWrites.push({ prog: activeProgram, name: loc.name, value: [x, y] });
    },
    uniform3f: (loc: { name?: string } | null, x: number, y: number, z: number) => {
      if (loc?.name) uniformWrites.push({ prog: activeProgram, name: loc.name, value: [x, y, z] });
    },
    uniform4f: (loc: { name?: string } | null, x: number, y: number, z: number, w: number) => {
      if (loc?.name) uniformWrites.push({ prog: activeProgram, name: loc.name, value: [x, y, z, w] });
    },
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
    createTexture: () => ({}),
    bindTexture: () => {},
    texImage2D: () => {},
    texParameteri: () => {},
    activeTexture: () => {},
    deleteTexture: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: (target: number, fbo: unknown) => {
      if (target === 0x8d40 || target === 0x8ca9) boundDrawFbo = fbo;
    },
    framebufferTexture2D: () => {},
    createRenderbuffer: () => ({}),
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferRenderbuffer: () => {},
    deleteRenderbuffer: () => {},
    drawBuffers: (bufs: number[]) => {
      if (boundDrawFbo === null) {
        if (bufs.length > 1 || (bufs.length === 1 && bufs[0] !== 0x0405 && bufs[0] !== 0x0000)) {
          throw new Error(`GL_INVALID_OPERATION: drawBuffers invalid on default framebuffer`);
        }
        return;
      }
      for (let i = 0; i < bufs.length; i++) {
        if (bufs[i] !== 0x0000 && bufs[i] !== 0x8ce0 + i) {
          throw new Error(
            `GL_INVALID_OPERATION: drawBuffers[${i}] = 0x${bufs[i]!.toString(16)} must be NONE or COLOR_ATTACHMENT${i}`,
          );
        }
      }
    },
    deleteFramebuffer: () => {},
    viewport: () => {},
    clearColor: () => {},
    clearStencil: () => {},
    clearBufferfv: () => {},
    clear: () => {},
    enable: () => {},
    disable: () => {},
    stencilFunc: () => {},
    stencilOp: () => {},
    stencilMask: () => {},
    blendFunc: () => {},
    drawArrays: () => {
      drawArraysCalls++;
      drawEvents.push({ op: 'arrays', programSrc: lastProgramSrc });
    },
    drawElements: () => {
      drawEvents.push({ op: 'elements', programSrc: lastProgramSrc });
    },
    get uploadedBuffers() {
      return uploadedBuffers;
    },
    get drawArraysCalls() {
      return drawArraysCalls;
    },
    get linkedPrograms() {
      return linkedPrograms;
    },
    drawEvents,
    uniformWrites,
    roadPassValues,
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

const triangle = (category: number) => ({
  vertices: new Float32Array([0, 0, 1, category, 0, 0, 100, 0, 1, category, 0, 0, 0, 100, 1, category, 0, 0]),
  indices: new Uint32Array([0, 1, 2]),
});

function setup(initialStyle = CLEAN_ATLAS_STYLE) {
  const gl = createMockWebGL2();
  const requested: string[] = [];
  const renderer = new MapRenderer(createFakeCanvas(gl), {
    initialStyle,
    onRequestTile: (c) => requested.push(`${c.z}/${c.x}/${c.y}`),
  });
  return { gl, renderer, requested };
}

describe('map styles', () => {
  it('changing the whole style uploads no new tile buffers', () => {
    const { gl, renderer } = setup(FANTASY_PARCHMENT_STYLE);
    renderer.uploadTile({
      coord: { z: 2, x: 2, y: 1 },
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: { polities: triangle(1) },
      lines: {},
      symbols: {},
    });
    renderer.renderFrame(16);
    const buffersBefore = gl.uploadedBuffers;

    renderer.setStyle(CLEAN_ATLAS_STYLE);
    renderer.renderFrame(32);
    expect(gl.uploadedBuffers).toBe(buffersBefore);
  });

  it('deduplicates identical shader programs across layers and caches them across style updates while resetting omitted uniforms to zero', () => {
    const { gl, renderer } = setup(CLEAN_ATLAS_STYLE);
    // 33 layers + 1 post-process share only 7 distinct shader source pairs
    expect(gl.linkedPrograms).toBeLessThan(12);
    const afterInit = gl.linkedPrograms;

    // Toggling layer visibility recompiles zero programs
    const toggled = renderer.getStyle();
    toggled.layers.find((l) => l.id === 'polities')!.visible = false;
    renderer.setStyle(toggled);
    expect(gl.linkedPrograms).toBe(afterInit);

    // Uniforms written by one layer (e.g. u_writeLandAux on landmass) are zeroed before a later layer on the same shared program omits them (polities)
    renderer.setStyle(CLEAN_ATLAS_STYLE);
    renderer.camera.centerAt(4, 46, 4);
    const vis = renderer.camera.visibleTiles(20);
    renderer.uploadTile({
      coord: vis[0]!,
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: { landmass: triangle(1), polities: triangle(2) },
      lines: {},
      symbols: {},
    });
    gl.uniformWrites.length = 0;
    renderer.renderFrame(16);
    const writeLandAuxValues = gl.uniformWrites
      .filter((w) => w.name === 'u_writeLandAux')
      .map((w) => w.value);
    expect(writeLandAuxValues).toEqual([1, 0]);
  });

  it('a broken custom shader on one layer is reported once and the map keeps drawing', () => {
    const { renderer } = setup();
    const broken = {
      ...CLEAN_ATLAS_STYLE,
      layers: CLEAN_ATLAS_STYLE.layers.map((l, i) =>
        i === 0 ? { ...l, fragmentShader: '#version 300 es\nvoid main() { BAD_GLSL; }' } : l,
      ),
    };
    const diagnostics = renderer.setStyle(broken);
    expect(diagnostics.map((d) => d.passId)).toEqual([CLEAN_ATLAS_STYLE.layers[0]!.id]);
    expect(() => renderer.renderFrame(48)).not.toThrow();
  });

  it.each(BUILT_IN_STYLES.map((s) => [s.name, s] as const))(
    'every shader of the built-in %s style passes the structural shader check',
    (_name, style) => {
      const { renderer } = setup();
      expect(renderer.setStyle(style)).toEqual([]);
    },
  );

  it('the renderer hands out a copy of its style, so a caller cannot edit the live one', () => {
    const { renderer } = setup();
    renderer.getStyle().layers.length = 0;
    expect(renderer.getStyle().layers.length).toBeGreaterThan(0);
  });

  it.each([
    [2.5, 1],
    [-0.4, 0],
  ])('a layer opacity of %f is stored as %i: opacity stays between 0 and 1', (asked, stored) => {
    const { renderer } = setup();
    renderer.setLayerOpacity('rivers', asked);
    expect(renderer.getStyle().layers.find((l) => l.id === 'rivers')?.opacity).toBe(stored);
  });
});

describe.each(BUILT_IN_STYLES.map((s) => [s.name, s] as const))('layer order of the %s style', (_name, style) => {
  const ids = style.layers.map((l) => l.id);
  const at = (id: string) => ids.indexOf(id);

  it('has no settlement blob layer', () => {
    expect(ids).not.toContain('settlements');
  });

  it('draws the ocean first', () => {
    expect(ids[0]).toBe('map-ocean');
  });

  it('draws relief shading after biomes, countries, subdivisions, religions, languages, and cultures, so their fills never hide it', () => {
    expect(at('terrain')).toBeGreaterThan(at('biomes'));
    expect(at('terrain')).toBeGreaterThan(at('polities'));
    expect(at('provinces')).toBeGreaterThan(at('polities'));
    expect(at('municipalities')).toBeGreaterThan(at('provinces'));
    expect(at('religions')).toBeGreaterThan(at('municipalities'));
    expect(at('languages')).toBe(at('religions') + 1);
    expect(at('cultures')).toBe(at('languages') + 1);
    expect(at('terrain')).toBeGreaterThan(at('cultures'));
    const langLayer = style.layers.find((l) => l.id === 'languages');
    expect(langLayer?.uniforms?.u_useLanguagePalette).toBe(1);
    expect(langLayer?.uniforms?.u_useCulturePalette).toBe(0);
    expect(langLayer?.stencilMode).toBe('test-mask');
    const cultLayer = style.layers.find((l) => l.id === 'cultures');
    expect(cultLayer?.uniforms?.u_useCulturePalette).toBe(1);
    expect(cultLayer?.uniforms?.u_useLanguagePalette).toBe(0);
    expect(cultLayer?.uniforms?.u_useReligionPalette).toBe(0);
    expect(cultLayer?.stencilMode).toBe('test-mask');
    const provLayer = style.layers.find((l) => l.id === 'provinces');
    expect(provLayer?.uniforms?.u_useSubdivisionTint).toBe(1);
    expect(provLayer?.stencilMode).toBe('test-mask');
    const muniLayer = style.layers.find((l) => l.id === 'municipalities');
    expect(muniLayer?.uniforms?.u_useSubdivisionTint).toBe(2);
    expect(muniLayer?.stencilMode).toBe('test-mask');
  });

  it('draws subdivision borders below national borders with maxZoom 13.5 and explicit ink colors', () => {
    expect(at('municipality-borders')).toBeGreaterThan(-1);
    expect(at('province-borders')).toBeGreaterThan(at('municipality-borders'));
    expect(at('borders')).toBeGreaterThan(at('province-borders'));
    const provBorder = style.layers.find((l) => l.id === 'province-borders');
    const muniBorder = style.layers.find((l) => l.id === 'municipality-borders');
    expect(provBorder?.maxZoom).toBe(13.5);
    expect(muniBorder?.maxZoom).toBe(13.5);
    expect(provBorder?.uniforms?.u_borderMode).toBe(2);
    expect(muniBorder?.uniforms?.u_borderMode).toBe(3);
    expect(provBorder?.uniforms?.u_strokeColor).toBeDefined();
    expect(muniBorder?.uniforms?.u_strokeColor).toBeDefined();
  });

  it('draws subdivision labels below country labels with explicit ink and halo colors', () => {
    expect(at('municipality-labels')).toBeGreaterThan(-1);
    expect(at('province-labels')).toBeGreaterThan(at('municipality-labels'));
    expect(at('country-labels')).toBeGreaterThan(at('province-labels'));
    const provLbl = style.layers.find((l) => l.id === 'province-labels');
    const muniLbl = style.layers.find((l) => l.id === 'municipality-labels');
    expect(provLbl?.uniforms?.u_textColor).toBeDefined();
    expect(provLbl?.uniforms?.u_haloColor).toBeDefined();
    expect(muniLbl?.uniforms?.u_textColor).toBeDefined();
    expect(muniLbl?.uniforms?.u_haloColor).toBeDefined();
  });

  it('draws rail, train services, airships and teleportation straight after roads, in that order', () => {
    const routes = at('routes');
    expect(ids.slice(routes + 1, routes + 6)).toEqual([
      'city-rail-tracks',
      'rails',
      'rail-services',
      'airships',
      'teleportation',
    ]);
  });

  it('draws the map frame straight after the coastlines', () => {
    expect(at('map-frame')).toBe(at('coastlines') + 1);
  });

  it('draws city layers from the ground up: ground, rail-ground, water, streets, rail-tracks, walls, buildings, details, rail-details', () => {
    const order = [
      'city-ground',
      'city-rail-ground',
      'city-water',
      'city-streets',
      'city-rail-tracks',
      'city-walls',
      'city-buildings',
      'city-details',
      'city-rail-details',
    ];
    expect(order.every((id) => ids.includes(id))).toBe(true);
    expect([...order].sort((a, b) => at(a) - at(b))).toEqual(order);
    expect(at('city-rail-ground')).toBeLessThan(at('lakes'));
    expect(at('city-rail-tracks')).toBeGreaterThan(at('routes'));
    expect(at('city-rail-tracks')).toBe(at('rails') - 1);
    expect(at('city-rail-details')).toBeGreaterThan(at('rails'));
    expect(at('city-rail-details')).toBeGreaterThan(at('rail-services'));
  });

  it('draws country and city labels over all city geometry, small city labels straight after city labels', () => {
    expect(at('country-labels')).toBeGreaterThan(at('city-rail-details'));
    expect(at('city-labels')).toBeGreaterThan(at('country-labels'));
    expect(at('city-micro-labels')).toBe(at('city-labels') + 1);
  });

  it.each([
    'provinces',
    'municipalities',
    'province-borders',
    'municipality-borders',
    'province-labels',
    'municipality-labels',
    'religions',
    'languages',
    'cultures',
    'rail-services',
    'airships',
    'teleportation',
  ])('keeps the %s layer hidden until the user turns it on', (id) => {
    const layer = style.layers.find((l) => l.id === id);
    expect(layer).toBeDefined();
    expect(layer?.visible).toBe(false);
  });

  it.each(['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details'])(
    'shows %s by default only on the Political style (hidden on non-political styles)',
    (id) => {
      const layer = style.layers.find((l) => l.id === id);
      expect(layer).toBeDefined();
      expect(layer?.visible).toBe(style.id === 'clean-atlas');
    },
  );
});

describe('tile requests', () => {
  it('a missing tile is asked for once, not again on every frame', () => {
    const { renderer, requested } = setup();
    renderer.renderFrame(16);
    const asked = [...requested];
    renderer.renderFrame(32);
    expect(asked.length).toBeGreaterThan(0);
    expect(requested).toEqual(asked);
  });

  it('a cancelled tile is asked for again on the next frame', () => {
    const { renderer, requested } = setup();
    renderer.renderFrame(16);
    const first = requested[0]!;
    const [z, x, y] = first.split('/').map(Number);
    const askedBefore = requested.length;
    renderer.cancelTile({ z: z!, x: x!, y: y! });
    renderer.renderFrame(32);
    expect(requested.slice(askedBefore)).toEqual([first]);
  });

  it('after the tiles are cleared every visible tile is asked for again', () => {
    const { renderer, requested } = setup();
    renderer.renderFrame(16);
    const asked = [...requested];
    renderer.clearTiles();
    renderer.renderFrame(32);
    expect(requested.slice(asked.length)).toEqual(asked);
  });

  it('with the camera at zoom 20 the tiles asked for are zoom 20 tiles', () => {
    const { renderer, requested } = setup();
    renderer.camera.centerAt(4, 46, 20);
    renderer.renderFrame(16);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.every((k) => k.startsWith('20/'))).toBe(true);
  });

  it('zooming out renders cached child tiles immediately while requesting parent tiles', () => {
    const { gl, renderer, requested } = setup();
    renderer.camera.centerAt(4, 46, 5);
    const z5Tiles = renderer.camera.visibleTiles(20);
    for (const coord of z5Tiles) {
      renderer.uploadTile({
        coord,
        terrainField: new Float32Array(66 * 66 * 4),
        polygons: { 'map-ocean': triangle(1) },
        lines: {},
        symbols: {},
      });
    }
    requested.length = 0;
    renderer.camera.centerAt(4, 46, 4);
    const drawsBefore = gl.drawArraysCalls;
    renderer.renderFrame(32);
    // Requests z4 parent tiles while immediately drawing z5 children as fallback
    expect(requested.some((k) => k.startsWith('4/'))).toBe(true);
    expect(gl.drawArraysCalls).toBeGreaterThan(drawsBefore);
  });

  it('renders city-streets in 3 casing/deck/overpass passes and routes in 2 casing/deck passes so road intersections fuse seamlessly', () => {
    const { gl, renderer } = setup();
    renderer.camera.centerAt(4, 46, 15);
    const vis = renderer.camera.visibleTiles(20);
    const lineBuf = {
      vertices: new Float32Array(10 * 4),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    };
    renderer.uploadTile({
      coord: vis[0]!,
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: {},
      lines: { 'city-streets': lineBuf, routes: lineBuf },
      symbols: {},
    });
    gl.roadPassValues.length = 0;
    renderer.renderFrame(16);
    // city-streets emits [1, 2, 3] (casings, decks, bridges/rail-spurs); routes emits [1, 2]
    expect(gl.roadPassValues).toEqual([1, 2, 3, 1, 2]);
  });

  it('patchTilePolygon and patchTileLayers attach lazy polygon, line, and symbol layers to cached tiles without discarding existing geometry', () => {
    const { renderer } = setup();
    const coord = { z: 4, x: 8, y: 5 };
    renderer.uploadTile({
      coord,
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: { 'map-ocean': triangle(1) },
      lines: {},
      symbols: {},
    });
    expect(renderer.getCachedTileCoords()).toContainEqual(coord);
    expect(renderer.patchTilePolygon(coord, 'religions', triangle(2))).toBe(true);
    expect(renderer.patchTilePolygon(coord, 'languages', triangle(3))).toBe(true);
    expect(renderer.patchTilePolygon(coord, 'cultures', triangle(4))).toBe(true);
    const dummyLineOrSym = {
      vertices: new Float32Array(30),
      indices: new Uint32Array([0, 1, 2]),
    };
    expect(
      renderer.patchTileLayers(coord, {
        polygons: { provinces: triangle(4) },
        lines: { 'province-borders': dummyLineOrSym },
        symbols: { 'province-labels': dummyLineOrSym },
      }),
    ).toBe(true);
    expect(
      renderer.patchTileLayers(
        { z: 4, x: 99, y: 99 },
        { polygons: { provinces: triangle(4) } },
      ),
    ).toBe(false);
    expect(renderer.patchTilePolygon({ z: 4, x: 99, y: 99 }, 'religions', triangle(2))).toBe(false);
    expect(renderer.patchTilePolygon({ z: 4, x: 99, y: 99 }, 'languages', triangle(3))).toBe(false);
    expect(renderer.patchTilePolygon({ z: 4, x: 99, y: 99 }, 'cultures', triangle(4))).toBe(false);
    expect(renderer.hasFreshTile(coord)).toBe(true);
  });
});

describe('WebGL context', () => {
  it('a canvas that cannot give a WebGL2 context is an error that names WebGL2', () => {
    expect(() => new MapRenderer(createFakeCanvas(null), { initialStyle: CLEAN_ATLAS_STYLE })).toThrow(/WebGL2/);
  });

  it('when the context is lost the renderer asks the browser to restore it, draws nothing meanwhile, and draws again once restored', () => {
    const { gl, renderer } = setup();
    renderer.renderFrame(16);

    let restoreRequested = false;
    for (const fn of gl.listeners.get('webglcontextlost') ?? []) {
      // The browser only restores a lost context if the handler calls preventDefault.
      fn({ preventDefault: () => { restoreRequested = true; } } as unknown as Event);
    }
    expect(restoreRequested).toBe(true);

    const drawsWhenLost = gl.drawArraysCalls;
    renderer.renderFrame(32);
    expect(gl.drawArraysCalls).toBe(drawsWhenLost);

    for (const fn of gl.listeners.get('webglcontextrestored') ?? []) fn({} as Event);
    renderer.renderFrame(48);
    expect(gl.drawArraysCalls).toBeGreaterThan(drawsWhenLost);
  });

  it('a destroyed renderer no longer listens for context events on the canvas', () => {
    const { gl, renderer } = setup();
    renderer.destroy();
    expect(gl.listeners.get('webglcontextlost')).toEqual([]);
    expect(gl.listeners.get('webglcontextrestored')).toEqual([]);
  });
});

describe('visible symbol hit-testing', () => {
  const symQuad = (ax: number, ay: number, x0: number, y0: number, x1: number, y1: number, cat: number) => ({
    vertices: new Float32Array([
      ax, ay, x0, y0, 0, 0, 20, 2, 100, cat,
      ax, ay, x1, y0, 1, 0, 20, 2, 100, cat,
      ax, ay, x1, y1, 1, 1, 20, 2, 100, cat,
      ax, ay, x0, y1, 0, 1, 20, 2, 100, cat,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  });

  it('hits only labels actually drawn on screen and ignores unlabeled bare city dots', () => {
    const { renderer } = setup();
    renderer.camera.centerAt(0, 0, 5.1);
    const coord = renderer.camera.visibleTiles(20)[0]!;
    // Upload one drawn realm label (cat 5) centered at (2048, 2048), one unlabeled bare village dot
    // (cat 11, NO text quad -> culled label) at (2048, 2048), and one labeled capital (cat 14 icon +
    // cat 4 text) at (2600, 2048).
    const realmQuad = symQuad(2048, 2048, -80, -14, 80, 14, 5);
    const unlabeledDot = symQuad(2048, 2048, -60, -4, -52, 4, 11);
    const capitalIcon = symQuad(2600, 2048, -7, -7, 7, 7, 14);
    const capitalText = symQuad(2600, 2048, -32, -28, 32, -10, 4);
    const cityVerts = new Float32Array(
      unlabeledDot.vertices.length + capitalIcon.vertices.length + capitalText.vertices.length,
    );
    cityVerts.set(unlabeledDot.vertices, 0);
    cityVerts.set(capitalIcon.vertices, unlabeledDot.vertices.length);
    cityVerts.set(capitalText.vertices, unlabeledDot.vertices.length + capitalIcon.vertices.length);
    renderer.uploadTile({
      coord,
      terrainField: new Float32Array(4),
      polygons: {},
      lines: {},
      symbols: {
        'country-labels': realmQuad,
        'city-labels': {
          vertices: cityVerts,
          indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]),
        },
      },
    });
    const m = renderer.camera.computeTileMatrix(coord, 4096);
    const project = (ax: number, ay: number) => {
      const w = m[3]! * ax + m[7]! * ay + m[15]!;
      return [
        (((m[0]! * ax + m[4]! * ay + m[12]!) / w) * 0.5 + 0.5) * renderer.camera.widthPx,
        (0.5 - ((m[1]! * ax + m[5]! * ay + m[13]!) / w) * 0.5) * renderer.camera.heightPx,
      ] as const;
    };
    const [cx, cy] = project(2048, 2048);
    const [capX, capY] = project(2600, 2048);

    // Clicking the left letters of the realm title hits the realm
    expect(renderer.queryVisibleSymbolAt(cx - 56, cy)?.kind).toBe('realm');
    // A labeled capital is clickable on both its name and its marker
    expect(renderer.queryVisibleSymbolAt(capX, capY - 20)?.kind).toBe('city');
    expect(renderer.queryVisibleSymbolAt(capX, capY)?.kind).toBe('city');

    // Hiding country-labels leaves NO hit over the bare unlabeled village dot (culled label cannot be clicked)
    renderer.setLayerVisibility('country-labels', false);
    expect(renderer.queryVisibleSymbolAt(cx, cy)).toBeNull();
    expect(renderer.queryVisibleSymbolAt(cx - 56, cy)).toBeNull();
  });

  it('supports optional coarse-pointer extraPadPx for touch taps while keeping mouse precision and ignoring culled dots', () => {
    const { renderer } = setup();
    renderer.camera.centerAt(0, 0, 5.1);
    const coord = renderer.camera.visibleTiles(20)[0]!;
    const unlabeledDot = symQuad(2048, 2048, -60, -4, -52, 4, 11);
    const capitalIcon = symQuad(2600, 2048, -7, -7, 7, 7, 14);
    const capitalText = symQuad(2600, 2048, -32, -28, 32, -10, 4);
    const cityVerts = new Float32Array(
      unlabeledDot.vertices.length + capitalIcon.vertices.length + capitalText.vertices.length,
    );
    cityVerts.set(unlabeledDot.vertices, 0);
    cityVerts.set(capitalIcon.vertices, unlabeledDot.vertices.length);
    cityVerts.set(capitalText.vertices, unlabeledDot.vertices.length + capitalIcon.vertices.length);
    renderer.uploadTile({
      coord,
      terrainField: new Float32Array(4),
      polygons: {},
      lines: {},
      symbols: {
        'city-labels': {
          vertices: cityVerts,
          indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]),
        },
      },
    });
    const m = renderer.camera.computeTileMatrix(coord, 4096);
    const project = (ax: number, ay: number) => {
      const w = m[3]! * ax + m[7]! * ay + m[15]!;
      return [
        (((m[0]! * ax + m[4]! * ay + m[12]!) / w) * 0.5 + 0.5) * renderer.camera.widthPx,
        (0.5 - ((m[1]! * ax + m[5]! * ay + m[13]!) / w) * 0.5) * renderer.camera.heightPx,
      ] as const;
    };
    const [cx, cy] = project(2048, 2048);
    const [capX, capY] = project(2600, 2048);

    // 16px off-center from the capital star misses on desktop mouse (extraPadPx = 0)
    expect(renderer.queryVisibleSymbolAt(capX + 16, capY)).toBeNull();
    // Coarse touch tap padding (extraPadPx = 12) matches the visible capital star
    expect(renderer.queryVisibleSymbolAt(capX + 16, capY, 12)?.kind).toBe('city');
    // Unlabeled bare dots remain excluded even with coarse padding
    expect(renderer.queryVisibleSymbolAt(cx - 56, cy, 12)).toBeNull();
  });

  it('triangulates concave/CW/CCW rings, extrudes mitered closed strokes, and draws highlight rings strictly below symbol labels', () => {
    // Concave arrow-shaped pentagon (5 vertices -> 3 triangles = 18 floats)
    const concave: Array<[number, number]> = [
      [0, 0],
      [2, 0],
      [2, 2],
      [1, 0.8],
      [0, 2],
    ];
    const trisCCW = triangulateSimpleRing(concave);
    expect(trisCCW.length).toBe(18);
    const trisCW = triangulateSimpleRing([...concave].reverse());
    expect(trisCW.length).toBe(18);

    const stroke = extrudeClosedRingStroke(concave, 2.0, 800, 600);
    expect(stroke.length).toBe(concave.length * 12);
    expect(stroke.every((v) => Number.isFinite(v))).toBe(true);

    const { gl, renderer } = setup();
    renderer.camera.centerAt(0, 0, 15.0);
    renderer.uploadGlyphAtlas({ width: 4, height: 4, alphaTexels: new Uint8Array(16).fill(255) });
    const coord = renderer.camera.visibleTiles(20)[0]!;
    renderer.uploadTile({
      coord,
      terrainField: new Float32Array(4),
      polygons: {},
      lines: {},
      symbols: {
        'city-micro-labels': symQuad(2048, 2048, -40, -10, 40, 10, 20),
      },
    });
    renderer.setHighlightRing([-0.1, -0.1, 0.1, -0.1, 0.1, 0.1, -0.1, 0.1]);
    gl.drawEvents.length = 0;
    renderer.renderFrame(16);

    const firstHighlightIdx = gl.drawEvents.findIndex(
      (e) => e.op === 'arrays' && e.programSrc.includes('u_color'),
    );
    const firstSymbolIdx = gl.drawEvents.findIndex(
      (e) => e.op === 'elements' && e.programSrc.includes('u_glyphAtlasTex'),
    );
    expect(firstHighlightIdx).toBeGreaterThanOrEqual(0);
    expect(firstSymbolIdx).toBeGreaterThan(firstHighlightIdx);
  });
});

describe('bare capital stars', () => {
  it('a capital star whose name was culled stays clickable on its own', () => {
    const { renderer } = setup();
    renderer.camera.centerAt(0, 0, 5.1);
    const coord = renderer.camera.visibleTiles(20)[0]!;
    // Only the star (cat 14) is drawn: the capital's name lost every placement to its neighbours.
    const star = [[-7, -7], [7, -7], [7, 7], [-7, 7]].flatMap(([x, y]) => [2600, 2048, x!, y!, 0, 0, 20, 2, 100, 14]);
    renderer.uploadTile({
      coord,
      terrainField: new Float32Array(4),
      polygons: {},
      lines: {},
      symbols: { 'city-labels': { vertices: new Float32Array(star), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) } },
    });
    const m = renderer.camera.computeTileMatrix(coord, 4096);
    const w = m[3]! * 2600 + m[7]! * 2048 + m[15]!;
    const capX = (((m[0]! * 2600 + m[4]! * 2048 + m[12]!) / w) * 0.5 + 0.5) * renderer.camera.widthPx;
    const capY = (0.5 - ((m[1]! * 2600 + m[5]! * 2048 + m[13]!) / w) * 0.5) * renderer.camera.heightPx;

    expect(renderer.queryVisibleSymbolAt(capX, capY)?.kind).toBe('city');
    expect(renderer.queryVisibleSymbolAt(capX + 10, capY, 12)?.kind).toBe('city');
  });
});
