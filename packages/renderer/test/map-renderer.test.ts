import { describe, expect, it } from 'vitest';
import {
  BIOMES_CLIMATE_STYLE,
  BUILT_IN_STYLES,
  CITY_LINE_FRAGMENT_GLSL,
  CITY_LINE_VERTEX_GLSL,
  CITY_POLYGON_FRAGMENT_GLSL,
  CITY_POLYGON_VERTEX_GLSL,
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  getDefaultShadersForPrimitive,
  getLayerShaderSource,
  HYPSOMETRIC_RELIEF_STYLE,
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
    linkProgram: () => {},
    getProgramParameter: (prog: { shaders: Array<{ src: string }> }) => {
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

  it('exports all 4 non-FMG BUILT_IN_STYLES with map-ocean, map-frame, hillshade overlay order, smooth coastal shelf, and 258x258 DEM upload', () => {
    expect(BUILT_IN_STYLES).toEqual([
      CLEAN_ATLAS_STYLE,
      FANTASY_PARCHMENT_STYLE,
      HYPSOMETRIC_RELIEF_STYLE,
      BIOMES_CLIMATE_STYLE,
    ]);
    expect(CLEAN_ATLAS_STYLE.id).toBe('clean-atlas');
    expect(CLEAN_ATLAS_STYLE.name).toBe('Political');
    expect(FANTASY_PARCHMENT_STYLE.id).toBe('fantasy-parchment');
    expect(FANTASY_PARCHMENT_STYLE.name).toBe('Parchment');
    expect(HYPSOMETRIC_RELIEF_STYLE.id).toBe('hypsometric-relief');
    expect(HYPSOMETRIC_RELIEF_STYLE.name).toBe('Topographic');
    expect(BIOMES_CLIMATE_STYLE.id).toBe('biomes-climate');
    expect(BIOMES_CLIMATE_STYLE.name).toBe('Biomes');

    // Distinct neutral studio backdrops outside meta.bounds
    expect(CLEAN_ATLAS_STYLE.backgroundColor).toEqual([0.082, 0.098, 0.125, 1.0]);
    expect(HYPSOMETRIC_RELIEF_STYLE.backgroundColor).toEqual([0.082, 0.098, 0.125, 1.0]);
    expect(BIOMES_CLIMATE_STYLE.backgroundColor).toEqual([0.082, 0.098, 0.125, 1.0]);
    expect(FANTASY_PARCHMENT_STYLE.backgroundColor).toEqual([0.133, 0.11, 0.086, 1.0]);

    for (const style of BUILT_IN_STYLES) {
      expect(style.id).not.toMatch(/fmg/i);
      expect(style.name).not.toMatch(/fmg/i);
      for (const l of style.layers) {
        expect(l.id).not.toMatch(/fmg/i);
      }
      for (const p of style.postProcess ?? []) {
        expect(p.id).not.toMatch(/fmg/i);
      }

      // First layer is bounded map-ocean writing aux.g=0, aux.a=1 via u_clearLandAux: 1
      const first = style.layers[0]!;
      expect(first.id).toBe('map-ocean');
      expect(first.source).toBe('map-ocean');
      expect(first.primitive).toBe('polygon');
      expect(first.stencilMode).toBe('none');
      expect(first.visible).toBe(true);
      expect(first.opacity).toBe(1.0);
      expect(first.uniforms?.u_clearLandAux).toBe(1);

      const ids = style.layers.map((l) => l.id);
      const landmassIdx = ids.indexOf('landmass');
      const biomesIdx = ids.indexOf('biomes');
      const politiesIdx = ids.indexOf('polities');
      const terrainIdx = ids.indexOf('terrain');
      const lakesIdx = ids.indexOf('lakes');
      const routesIdx = ids.indexOf('routes');
      const railsIdx = ids.indexOf('rails');
      const airshipsIdx = ids.indexOf('airships');
      const teleportationIdx = ids.indexOf('teleportation');
      const coastlinesIdx = ids.indexOf('coastlines');
      const frameIdx = ids.indexOf('map-frame');
      const cityGroundIdx = ids.indexOf('city-ground');
      const cityWaterIdx = ids.indexOf('city-water');
      const cityStreetsIdx = ids.indexOf('city-streets');
      const cityWallsIdx = ids.indexOf('city-walls');
      const cityBuildingsIdx = ids.indexOf('city-buildings');
      const cityDetailsIdx = ids.indexOf('city-details');
      const countryLabelsIdx = ids.indexOf('country-labels');
      const cityLabelsIdx = ids.indexOf('city-labels');
      const cityMicroLabelsIdx = ids.indexOf('city-micro-labels');

      expect(landmassIdx).toBe(1);
      expect(biomesIdx).toBeGreaterThan(landmassIdx);
      expect(politiesIdx).toBeGreaterThan(biomesIdx);
      // Terrain relief overlay MUST come after biomes and polities so biomes never hide relief!
      expect(terrainIdx).toBeGreaterThan(biomesIdx);
      expect(terrainIdx).toBeGreaterThan(politiesIdx);
      expect(lakesIdx).toBeGreaterThan(terrainIdx);

      const bordersLayer = style.layers.find((l) => l.id === 'borders');
      expect(bordersLayer).toBeDefined();
      expect(bordersLayer!.uniforms?.u_borderMode).toBe(1);
      expect(Number(bordersLayer!.uniforms?.u_lineWidthPx)).toBeGreaterThanOrEqual(3.2);
      expect(bordersLayer!.uniforms?.u_accentColor).toBeDefined();

      // Rails, the train services drawn over them (owner, 2026-11-19: the Train Routes layer),
      // airships, and teleportation line layers appear right after routes, use high-contrast
      // accessible palettes, and are hidden by default
      expect(railsIdx).toBe(routesIdx + 1);
      expect(style.layers.findIndex((l) => l.id === 'rail-services')).toBe(routesIdx + 2);
      expect(airshipsIdx).toBe(routesIdx + 3);
      expect(teleportationIdx).toBe(routesIdx + 4);
      for (const specialId of ['rails', 'airships', 'teleportation'] as const) {
        const specLayer = style.layers.find((l) => l.id === specialId);
        expect(specLayer).toBeDefined();
        expect(specLayer!.source).toBe(specialId);
        expect(specLayer!.primitive).toBe('line');
        expect(specLayer!.visible).toBe(false);
        expect(Number(specLayer!.uniforms?.u_lineWidthPx)).toBeGreaterThanOrEqual(3.8);
      }
      expect(style.layers[railsIdx]!.uniforms?.u_strokeColor).toEqual([0.07, 0.09, 0.12, 0.98]);
      expect(style.layers[railsIdx]!.uniforms?.u_accentColor).toEqual([0.98, 0.99, 1.0, 0.98]);
      expect(style.layers[airshipsIdx]!.uniforms?.u_strokeColor).toEqual([0.0, 0.35, 0.74, 0.98]);
      expect(style.layers[airshipsIdx]!.uniforms?.u_accentColor).toEqual([0.97, 0.99, 1.0, 0.98]);
      expect(style.layers[teleportationIdx]!.uniforms?.u_strokeColor).toEqual([0.72, 0.0, 0.45, 0.98]);
      expect(style.layers[teleportationIdx]!.uniforms?.u_accentColor).toEqual([1.0, 0.96, 0.76, 0.98]);

      // Crisp map-frame neatline right after coastlines, and integrated cartographic city layer ordering (no brown blob)
      const riversIdx = ids.indexOf('rivers');
      const bordersIdx = ids.indexOf('borders');
      expect(frameIdx).toBe(coastlinesIdx + 1);
      expect(ids).not.toContain('settlements');
      expect(cityGroundIdx).toBeGreaterThan(terrainIdx);
      expect(cityGroundIdx).toBeLessThan(lakesIdx);
      expect(cityWaterIdx).toBeGreaterThan(riversIdx);
      expect(cityWaterIdx).toBeLessThan(bordersIdx);
      expect(cityStreetsIdx).toBe(routesIdx - 1);
      expect(cityWallsIdx).toBe(frameIdx + 1);
      expect(cityBuildingsIdx).toBe(cityWallsIdx + 1);
      expect(cityDetailsIdx).toBe(cityBuildingsIdx + 1);
      expect(countryLabelsIdx).toBeGreaterThan(cityDetailsIdx);
      expect(cityLabelsIdx).toBeGreaterThan(countryLabelsIdx);
      expect(cityMicroLabelsIdx).toBe(cityLabelsIdx + 1);

      for (const cityId of [
        'city-ground',
        'city-water',
        'city-streets',
        'city-walls',
        'city-buildings',
        'city-details',
      ] as const) {
        const shader = getLayerShaderSource(style, cityId);
        expect(shader?.fragment).toContain('outAux = vec4(0.0, 0.0, 0.0, 0.0)');
        expect(shader?.fragment).toContain('getStylePalette');
      }
      for (const lblId of ['country-labels', 'city-labels', 'city-micro-labels'] as const) {
        const lblLayer = style.layers.find((l) => l.id === lblId);
        expect(lblLayer).toBeDefined();
        expect(lblLayer!.source).toBe(lblId);
        expect(lblLayer!.primitive).toBe('symbol');
        expect(lblLayer!.visible).toBe(true);
        expect(lblLayer!.opacity).toBe(1.0);
        expect(lblLayer!.uniforms?.u_textColor).toBeDefined();
        expect(lblLayer!.uniforms?.u_haloColor).toBeDefined();
      }
      const frameLayer = style.layers[frameIdx]!;
      expect(frameLayer.source).toBe('map-frame');
      expect(frameLayer.primitive).toBe('line');
      expect(frameLayer.visible).toBe(true);
      expect(frameLayer.opacity).toBe(0.95);
      expect(frameLayer.uniforms?.u_lineWidthPx).toBe(2.2);

      // High-res Sobel relief at ALL zooms, preserving mrtAuxTex; shaded from the elevation alone —
      // no invented ridges (owner, 2026-11-20: relief "needs to show what's really there").
      const terrainShader = getLayerShaderSource(style, 'terrain');
      expect(terrainShader?.kind).toBe('layer');
      expect(terrainShader?.fragment).not.toContain('smoothstep(5.0, 10.5');
      expect(terrainShader?.fragment).not.toContain('erodedRidge');
      expect(terrainShader?.fragment).toContain('hTL');
      expect(terrainShader?.fragment).toContain('L2');
      expect(terrainShader?.fragment).toContain('outAux = vec4(0.0, 0.0, 0.0, 0.0)');

      // Post-process coastal effects strictly gated inside map bounds (aux.a > 0.5 && aux.g < 0.5) with smooth averaging
      const postPass = style.postProcess?.[0];
      expect(postPass).toBeDefined();
      expect(postPass!.fragmentShader).toContain('aux.a > 0.5 && aux.g < 0.5');
      expect(postPass!.fragmentShader).not.toContain('max(hit,');
    }

    // Hypsometric Relief has dedicated hypsometric-tint layer between landmass and biomes
    const hypsoIds = HYPSOMETRIC_RELIEF_STYLE.layers.map((l) => l.id);
    expect(hypsoIds.indexOf('hypsometric-tint')).toBe(2);
    const hypsoTintShader = getLayerShaderSource(HYPSOMETRIC_RELIEF_STYLE, 'hypsometric-tint');
    expect(hypsoTintShader?.fragment).toContain('outAux = vec4(0.0, 0.0, 0.0, 0.0)');

    // Default terrain-field shader also removes smoothstep(5.0, 10.5, u_zoom)
    const defaultTerrain = getDefaultShadersForPrimitive('terrain-field');
    expect(defaultTerrain.fragment).not.toContain('smoothstep(5.0, 10.5');
    expect(defaultTerrain.fragment).not.toContain('erodedRidge');

    // Symbol vertex shader scales settlement & realm offsets smoothly with u_zoom (without u_pixelRatio double-scaling)
    const defaultSymbol = getDefaultShadersForPrimitive('symbol');
    expect(defaultSymbol.vertex).toContain('settlementScale');
    expect(defaultSymbol.vertex).toContain('smoothstep(3.6, 10.5, u_zoom)');
    expect(defaultSymbol.vertex).not.toContain('u_pixelRatio');

    // Default line shaders support zoom-responsive river channels, continuous screen-pixel metrics, railway cross-ties, airship diamonds, and teleportation ring-and-bead chains
    const defaultLine = getDefaultShadersForPrimitive('line');
    expect(defaultLine.vertex).toContain('u_borderMode');
    expect(defaultLine.fragment).toContain('u_borderMode');
    expect(defaultLine.vertex).toContain('pxPerTileUnit');
    expect(defaultLine.vertex).toContain('v_lineMetrics');
    expect(defaultLine.vertex).toContain('pow(1.42, clamp(u_zoom - 4.5, -1.5, 4.2))');
    expect(defaultLine.vertex).toContain('smoothstep(7.2, 9.8, u_zoom)');
    expect(defaultLine.fragment).toContain('v_lineMetrics');
    expect(defaultLine.fragment).toContain('smoothstep(1.0 - edgeAa, 1.0, absY)');
    expect(defaultLine.fragment).toContain('bankRim');
    expect(defaultLine.fragment).toContain('crosstie');
    expect(defaultLine.fragment).toContain('manhattan');
    expect(defaultLine.fragment).toContain('filament');
    expect(defaultLine.fragment).toContain('sigilManhattan');

    // Rail tunnels: the vertex shader hands the fragment the tunnel code (scalarB = 1 + start
    // portal + 2 * end portal) and the distance left to the piece end (scalarA, in tile units)
    // in screen pixels; the fragment draws a lighter dashed core and a tick at each portal.
    expect(defaultLine.vertex).toContain('out vec2 v_tunnel;');
    expect(defaultLine.vertex).toContain('v_tunnel = vec2(a_meta.w, a_meta.z * pxPerTileUnit);');
    // Only tunnel pieces (scalarB > 0.5) are widened, so portal ticks stand past the track.
    expect(defaultLine.vertex).toContain('if (a_meta.w > 0.5) desiredWidthPx *= 1.8;');
    expect(defaultLine.fragment).toContain('in vec2 v_tunnel;');
    expect(defaultLine.fragment).toContain('if (isRail && v_tunnel.x > 0.5)');
    expect(defaultLine.fragment).toContain('portalTick');
    expect(defaultLine.fragment).toContain('tunnelDash');
    // Open rail keeps its cross-tie drawing, in a branch the tunnel test comes before.
    expect(defaultLine.fragment.indexOf('if (isRail && v_tunnel.x > 0.5)')).toBeLessThan(
      defaultLine.fragment.indexOf('} else if (isRail) {'),
    );
    // Every style draws rails with the default line shaders, so tunnels show in all of them.
    expect(BUILT_IN_STYLES.length).toBeGreaterThanOrEqual(4);
    for (const style of BUILT_IN_STYLES) {
      const rails = style.layers.find((l) => l.id === 'rails');
      expect(rails?.fragmentShader).toBeUndefined();
      expect(rails?.vertexShader).toBeUndefined();
    }

    // Verify getLayerShaderSource returns layer + postProcess GLSL and null on missing IDs
    const terrainSrc = getLayerShaderSource(CLEAN_ATLAS_STYLE, 'terrain');
    expect(terrainSrc?.kind).toBe('layer');
    expect(terrainSrc?.vertex).toContain('textureSize');
    expect(terrainSrc?.fragment).toContain('outColor');

    const riversSrc = getLayerShaderSource(CLEAN_ATLAS_STYLE, 'rivers');
    expect(riversSrc?.kind).toBe('layer');
    expect(riversSrc?.vertex).toContain('u_taperByScalarA');

    const postId = CLEAN_ATLAS_STYLE.postProcess?.[0]?.id ?? 'coastal-shelf';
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

    // Upload 66x66, 130x130, and 258x258 high-res terrain tiles
    const vis = renderer.camera.visibleTiles(16)[0]!;
    renderer.uploadTile({
      coord: { z: 2, x: 0, y: 0 },
      terrainField: new Float32Array(66 * 66 * 4),
      polygons: {},
      lines: {},
      symbols: {},
    });
    renderer.uploadTile({
      coord: { z: 2, x: 1, y: 0 },
      terrainField: new Float32Array(130 * 130 * 4),
      polygons: {},
      lines: {},
      symbols: {},
    });
    renderer.uploadTile({
      coord: vis,
      terrainField: new Float32Array(258 * 258 * 4),
      polygons: {
        'map-ocean': {
          vertices: new Float32Array([0, 0, 1, 0, 0, 0, 200, 0, 1, 0, 0, 0, 0, 200, 1, 0, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
        landmass: {
          vertices: new Float32Array([0, 0, 1, 1, 0, 0, 100, 0, 1, 1, 0, 0, 0, 100, 1, 1, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
        lakes: {
          vertices: new Float32Array([0, 0, 1, 2, 0, 0, 50, 0, 1, 2, 0, 0, 0, 50, 1, 2, 0, 0]),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
      lines: {
        'map-frame': {
          vertices: new Float32Array(3 * 10),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
      symbols: {},
    });
    expect(mockGl.texSizes).toEqual([
      [66, 66],
      [130, 130],
      [258, 258],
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
        'country-labels': {
          vertices: new Float32Array(3 * 10),
          indices: new Uint32Array([0, 1, 2]),
        },
        'city-labels': {
          vertices: new Float32Array(3 * 10),
          indices: new Uint32Array([0, 1, 2]),
        },
      },
    });

    renderer.setLayerOpacity('rivers', 2.5);
    expect(renderer.getStyle().layers.find((l) => l.id === 'rivers')?.opacity).toBe(1);
    renderer.setLayerOpacity('rivers', -0.4);
    expect(renderer.getStyle().layers.find((l) => l.id === 'rivers')?.opacity).toBe(0);
    renderer.setLayerVisibility('country-labels', false);
    expect(renderer.getStyle().layers.find((l) => l.id === 'country-labels')?.visible).toBe(false);
    expect(renderer.getStyle().layers.find((l) => l.id === 'city-labels')?.visible).toBe(true);
    renderer.setLayerVisibility('country-labels', true);
    renderer.setLayerVisibility('city-labels', false);
    expect(renderer.getStyle().layers.find((l) => l.id === 'city-labels')?.visible).toBe(false);
    expect(renderer.getStyle().layers.find((l) => l.id === 'country-labels')?.visible).toBe(true);
    renderer.setLayerVisibility('city-labels', true);

    const drawsBefore = mockGl.drawElementsCalls;
    renderer.renderFrame(64);
    expect(mockGl.drawElementsCalls).toBeGreaterThan(drawsBefore);

    // Pending missing tiles should not re-request until clearTiles() or cancelTile()
    const countAfterFirstFrame = requested.length;
    renderer.renderFrame(80);
    expect(requested.length).toBe(countAfterFirstFrame);

    if (countAfterFirstFrame > 0) {
      const canceledKey = requested[0]!;
      const [cz, cx, cy] = canceledKey.split('/').map(Number);
      renderer.cancelTile({ z: cz!, x: cx!, y: cy! });
      renderer.renderFrame(84);
      expect(requested.length).toBe(countAfterFirstFrame + 1);
      expect(requested[requested.length - 1]).toBe(canceledKey);
    }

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

    // Verify City GLSL shaders expose valid ES 3.00 structure and MRT aux preservation
    expect(CITY_POLYGON_VERTEX_GLSL).toContain('a_meta');
    expect(CITY_POLYGON_FRAGMENT_GLSL).toContain('case 26:');
    expect(CITY_LINE_VERTEX_GLSL).toContain('exp2(u_zoom - u_tileCoord.x)');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('outAux = vec4(0.0, 0.0, 0.0, 0.0)');
    const defaultSymbol = getDefaultShadersForPrimitive('symbol');
    expect(defaultSymbol.fragment).toContain('outAux = vec4(0.0, 0.0, 0.0, 0.0)');
    expect(defaultSymbol.fragment).toContain('19.5');

    // Verify camera zoom ceiling reaches z20 tile requests
    renderer.camera.centerAt(4, 46, 20);
    renderer.clearTiles();
    renderer.renderFrame(144);
    expect(requested.some((k) => k.startsWith('20/'))).toBe(true);

    renderer.destroy();
    expect(mockGl.listeners.get('webglcontextlost')?.length ?? 0).toBe(0);
  });
});
