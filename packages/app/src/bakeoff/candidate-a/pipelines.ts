import commonWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/common.wgsl?raw';
import cityLineWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/city_line.wgsl?raw';
import cityPolygonWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/city_polygon.wgsl?raw';
import lineWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/line.wgsl?raw';
import polygonWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/polygon.wgsl?raw';
import postprocessWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/postprocess.wgsl?raw';
import riverWaterWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/river_water.wgsl?raw';
import symbolWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/symbol.wgsl?raw';
import terrainHillshadeWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/terrain_hillshade.wgsl?raw';
import terrainParchmentWgsl from '../../../../worldgen/crate/wasm/src/bakeoff_wgsl/terrain_parchment.wgsl?raw';
import terrainComputeWgsl from './terrain-compute.wgsl?raw';
import lineExtrudeComputeWgsl from './line-extrude-compute.wgsl?raw';
import {
  MSAA_SAMPLE_COUNT,
  UNIFIED_STENCIL_REF,
  buildDepthStencilState,
  createCandidateALayouts,
  withGpuErrorScopes,
  type CandidateALayouts,
} from './pipeline-layouts.js';
import type { LayerPassSpec, PostProcessKind, ShaderFamily } from './theme-plan.js';

export { MSAA_SAMPLE_COUNT, UNIFIED_STENCIL_REF, withGpuErrorScopes, type CandidateALayouts };

const SCENE_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const VERTEX_LAYOUT_24B = [
  {
    arrayStride: 24,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x2' },
      { shaderLocation: 1, offset: 8, format: 'float32x4' },
    ],
  },
];

const VERTEX_LAYOUT_40B = [
  {
    arrayStride: 40,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x2' },
      { shaderLocation: 1, offset: 8, format: 'float32x2' },
      { shaderLocation: 2, offset: 16, format: 'float32x2' },
      { shaderLocation: 3, offset: 24, format: 'float32x4' },
    ],
  },
];

export interface CandidateAPipelineBank {
  readonly layouts: CandidateALayouts;
  readonly terrainCompute: GPUComputePipeline;
  readonly lineExtrudeCompute: GPUComputePipeline;
  readonly postCoastalShelf: GPURenderPipeline;
  readonly postParchmentGrain: GPURenderPipeline;
  getScenePipeline(pass: LayerPassSpec): GPURenderPipeline;
  getPostPipeline(kind: PostProcessKind): GPURenderPipeline;
}

interface ShaderModuleSet {
  readonly terrainHillshade: GPUShaderModule;
  readonly terrainParchment: GPUShaderModule;
  readonly polygon: GPUShaderModule;
  readonly riverWater: GPUShaderModule;
  readonly line: GPUShaderModule;
  readonly cityPolygon: GPUShaderModule;
  readonly cityLine: GPUShaderModule;
  readonly symbol: GPUShaderModule;
  readonly postprocess: GPUShaderModule;
}

function compileRenderModules(device: GPUDevice): ShaderModuleSet {
  const mk = (label: string, src: string): GPUShaderModule =>
    device.createShaderModule({ label, code: `${commonWgsl}\n${src}` });
  return {
    terrainHillshade: mk('terrain_hillshade.wgsl', terrainHillshadeWgsl),
    terrainParchment: mk('terrain_parchment.wgsl', terrainParchmentWgsl),
    polygon: mk('polygon.wgsl', polygonWgsl),
    riverWater: mk('river_water.wgsl', riverWaterWgsl),
    line: mk('line.wgsl', lineWgsl),
    cityPolygon: mk('city_polygon.wgsl', cityPolygonWgsl),
    cityLine: mk('city_line.wgsl', cityLineWgsl),
    symbol: mk('symbol.wgsl', symbolWgsl),
    postprocess: mk('postprocess.wgsl', postprocessWgsl),
  };
}

function resolveShaderSpec(
  shader: ShaderFamily,
  mods: ShaderModuleSet,
  layouts: CandidateALayouts,
): { module: GPUShaderModule; fsEntry: string; layout: GPUPipelineLayout; buffers: unknown[] } {
  switch (shader) {
    case 'terrain-hillshade':
      return { module: mods.terrainHillshade, fsEntry: 'fs_main', layout: layouts.terrainLayout, buffers: [] };
    case 'terrain-parchment':
      return { module: mods.terrainParchment, fsEntry: 'fs_main', layout: layouts.terrainLayout, buffers: [] };
    case 'polygon':
      return { module: mods.polygon, fsEntry: 'fs_main', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_24B };
    case 'river-water':
      return { module: mods.riverWater, fsEntry: 'fs_river_water', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_24B };
    case 'river-bar':
      return { module: mods.riverWater, fsEntry: 'fs_river_bar', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_24B };
    case 'line':
      return { module: mods.line, fsEntry: 'fs_main', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_40B };
    case 'city-polygon':
      return { module: mods.cityPolygon, fsEntry: 'fs_main', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_24B };
    case 'city-line':
      return { module: mods.cityLine, fsEntry: 'fs_main', layout: layouts.standardLayout, buffers: VERTEX_LAYOUT_40B };
    case 'symbol':
      return { module: mods.symbol, fsEntry: 'fs_main', layout: layouts.symbolLayout, buffers: VERTEX_LAYOUT_40B };
  }
}

function createPostPipeline(
  device: GPUDevice,
  layout: GPUPipelineLayout,
  module: GPUShaderModule,
  entryPoint: string,
  swapFormat: GPUTextureFormat,
): GPURenderPipeline {
  return device.createRenderPipeline({
    label: `rp-post-${entryPoint}`,
    layout,
    vertex: { module, entryPoint: 'vs_fullscreen', buffers: [] },
    fragment: { module, entryPoint, targets: [{ format: swapFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
}

/** Creates all explicit layouts, compute pipelines, post-process pipelines, and scene pipeline cache. */
export function createPipelineBank(
  device: GPUDevice,
  swapFormat: GPUTextureFormat,
  float32Filterable: boolean,
): CandidateAPipelineBank {
  const layouts = createCandidateALayouts(device, float32Filterable);
  const mods = compileRenderModules(device);
  const terrainCsMod = device.createShaderModule({ label: 'terrain-compute.wgsl', code: terrainComputeWgsl });
  const lineCsMod = device.createShaderModule({ label: 'line-extrude-compute.wgsl', code: lineExtrudeComputeWgsl });

  const terrainCompute = device.createComputePipeline({
    label: 'cp-terrain',
    layout: layouts.terrainComputeLayout,
    compute: { module: terrainCsMod, entryPoint: 'cs_terrain' },
  });
  const lineExtrudeCompute = device.createComputePipeline({
    label: 'cp-line-extrude',
    layout: layouts.lineExtrudeLayout,
    compute: { module: lineCsMod, entryPoint: 'cs_line_extrude' },
  });
  const postCoastalShelf = createPostPipeline(device, layouts.postProcessLayout, mods.postprocess, 'fs_coastal_shelf', swapFormat);
  const postParchmentGrain = createPostPipeline(device, layouts.postProcessLayout, mods.postprocess, 'fs_parchment_grain', swapFormat);

  const cache = new Map<string, GPURenderPipeline>();
  const getScenePipeline = (pass: LayerPassSpec): GPURenderPipeline => {
    const key = `${pass.shader}|${pass.stencil}|${String(pass.symbolOceanPass)}`;
    const existing = cache.get(key);
    if (existing) return existing;
    const spec = resolveShaderSpec(pass.shader, mods, layouts);
    const auxWriteMask = pass.symbolOceanPass === false ? 0 : GPUColorWrite.ALL;
    const isTerrain = pass.shader === 'terrain-hillshade' || pass.shader === 'terrain-parchment';
    const constants = isTerrain && !float32Filterable ? { USE_MANUAL_BILINEAR: 1 } : undefined;
    const pipeline = device.createRenderPipeline({
      label: `rp-${key}`,
      layout: spec.layout,
      vertex: { module: spec.module, entryPoint: 'vs_main', buffers: spec.buffers },
      fragment: {
        module: spec.module,
        entryPoint: spec.fsEntry,
        ...(constants ? { constants } : {}),
        targets: [
          { format: 'rgba8unorm', blend: SCENE_BLEND, writeMask: GPUColorWrite.ALL },
          { format: 'rgba8unorm', blend: SCENE_BLEND, writeMask: auxWriteMask },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: buildDepthStencilState(pass.stencil, pass.symbolOceanPass),
      multisample: { count: MSAA_SAMPLE_COUNT },
    });
    cache.set(key, pipeline);
    return pipeline;
  };

  return {
    layouts,
    terrainCompute,
    lineExtrudeCompute,
    postCoastalShelf,
    postParchmentGrain,
    getScenePipeline,
    getPostPipeline: (kind) => (kind === 'parchment-grain' ? postParchmentGrain : postCoastalShelf),
  };
}
