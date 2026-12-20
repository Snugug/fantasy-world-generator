import type { StencilMode } from './theme-plan.js';
import { FRAME_UNIFORM_BYTES, TILE_UNIFORM_BYTES } from './uniforms.js';

export const MSAA_SAMPLE_COUNT = 4;
/** Single unified stencil reference for all 6 stencil modes + 2-pass ocean/land symbols. */
export const UNIFIED_STENCIL_REF = 0x03;

export interface CandidateALayouts {
  readonly frameBgl: GPUBindGroupLayout;
  readonly tileBgl: GPUBindGroupLayout;
  readonly terrainTileBgl: GPUBindGroupLayout;
  readonly emptyBgl: GPUBindGroupLayout;
  readonly symbolAtlasBgl: GPUBindGroupLayout;
  readonly postProcessBgl: GPUBindGroupLayout;
  readonly terrainComputeWorldBgl: GPUBindGroupLayout;
  readonly terrainComputeOutBgl: GPUBindGroupLayout;
  readonly lineExtrudeBgl: GPUBindGroupLayout;
  readonly standardLayout: GPUPipelineLayout;
  readonly terrainLayout: GPUPipelineLayout;
  readonly symbolLayout: GPUPipelineLayout;
  readonly postProcessLayout: GPUPipelineLayout;
  readonly terrainComputeLayout: GPUPipelineLayout;
  readonly lineExtrudeLayout: GPUPipelineLayout;
}

/** Runs `fn` inside paired `'validation'` and `'out-of-memory'` WebGPU error scopes. */
export async function withGpuErrorScopes<T>(
  device: GPUDevice,
  label: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  try {
    return await fn();
  } finally {
    const oomErr = await device.popErrorScope();
    const valErr = await device.popErrorScope();
    if (oomErr) console.error(`[candidate-a][OOM][${label}] ${oomErr.message}`);
    if (valErr) console.error(`[candidate-a][validation][${label}] ${valErr.message}`);
  }
}

function createComputeBgls(device: GPUDevice): {
  terrainComputeWorldBgl: GPUBindGroupLayout;
  terrainComputeOutBgl: GPUBindGroupLayout;
  lineExtrudeBgl: GPUBindGroupLayout;
} {
  const c = GPUShaderStage.COMPUTE;
  const terrainComputeWorldBgl = device.createBindGroupLayout({
    label: 'bgl-terrain-compute-world',
    entries: [
      { binding: 0, visibility: c, buffer: { type: 'uniform' } },
      { binding: 1, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: c, buffer: { type: 'read-only-storage' } },
    ],
  });
  const terrainComputeOutBgl = device.createBindGroupLayout({
    label: 'bgl-terrain-compute-out',
    entries: [{ binding: 0, visibility: c, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } }],
  });
  const lineExtrudeBgl = device.createBindGroupLayout({
    label: 'bgl-line-extrude',
    entries: [
      { binding: 0, visibility: c, buffer: { type: 'uniform' } },
      { binding: 1, visibility: c, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: c, buffer: { type: 'storage' } },
      { binding: 3, visibility: c, buffer: { type: 'storage' } },
    ],
  });
  return { terrainComputeWorldBgl, terrainComputeOutBgl, lineExtrudeBgl };
}

/** Creates explicit `@group(0)`/`@group(1)`/`@group(2)` and compute bind-group & pipeline layouts. */
export function createCandidateALayouts(
  device: GPUDevice,
  float32Filterable: boolean,
): CandidateALayouts {
  const vf = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const frag = GPUShaderStage.FRAGMENT;
  const frameBgl = device.createBindGroupLayout({
    label: 'bgl-frame',
    entries: [{ binding: 0, visibility: vf, buffer: { type: 'uniform', minBindingSize: FRAME_UNIFORM_BYTES } }],
  });
  const tileBgl = device.createBindGroupLayout({
    label: 'bgl-tile',
    entries: [{ binding: 0, visibility: vf, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: TILE_UNIFORM_BYTES } }],
  });
  const terrainTileBgl = device.createBindGroupLayout({
    label: 'bgl-terrain-tile',
    entries: [
      { binding: 0, visibility: vf, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: TILE_UNIFORM_BYTES } },
      { binding: 1, visibility: frag, texture: { sampleType: float32Filterable ? 'float' : 'unfilterable-float' } },
      { binding: 2, visibility: frag, sampler: { type: float32Filterable ? 'filtering' : 'non-filtering' } },
    ],
  });
  const emptyBgl = device.createBindGroupLayout({ label: 'bgl-empty', entries: [] });
  const symbolAtlasBgl = device.createBindGroupLayout({
    label: 'bgl-symbol-atlas',
    entries: [
      { binding: 0, visibility: frag, texture: { sampleType: 'float' } },
      { binding: 1, visibility: frag, sampler: { type: 'filtering' } },
    ],
  });
  const postProcessBgl = device.createBindGroupLayout({
    label: 'bgl-postprocess',
    entries: [
      { binding: 0, visibility: frag, texture: { sampleType: 'float' } },
      { binding: 1, visibility: frag, texture: { sampleType: 'float' } },
      { binding: 2, visibility: frag, sampler: { type: 'filtering' } },
    ],
  });
  const { terrainComputeWorldBgl, terrainComputeOutBgl, lineExtrudeBgl } = createComputeBgls(device);
  return {
    frameBgl,
    tileBgl,
    terrainTileBgl,
    emptyBgl,
    symbolAtlasBgl,
    postProcessBgl,
    terrainComputeWorldBgl,
    terrainComputeOutBgl,
    lineExtrudeBgl,
    standardLayout: device.createPipelineLayout({ label: 'pl-standard', bindGroupLayouts: [frameBgl, tileBgl] }),
    terrainLayout: device.createPipelineLayout({ label: 'pl-terrain', bindGroupLayouts: [frameBgl, terrainTileBgl] }),
    symbolLayout: device.createPipelineLayout({ label: 'pl-symbol', bindGroupLayouts: [frameBgl, tileBgl, symbolAtlasBgl] }),
    postProcessLayout: device.createPipelineLayout({ label: 'pl-post', bindGroupLayouts: [frameBgl, emptyBgl, postProcessBgl] }),
    terrainComputeLayout: device.createPipelineLayout({ label: 'pl-terrain-cs', bindGroupLayouts: [terrainComputeWorldBgl, terrainComputeOutBgl] }),
    lineExtrudeLayout: device.createPipelineLayout({ label: 'pl-line-cs', bindGroupLayouts: [lineExtrudeBgl] }),
  };
}

/** Maps all 6 2-bit stencil modes and 2-pass ocean/land symbols to unified `ref = 0x03` states. */
export function buildDepthStencilState(
  mode: StencilMode,
  symbolOceanPass: boolean | null,
): Record<string, unknown> {
  let compare: GPUCompareFunction = 'always';
  let passOp: GPUStencilOperation = 'keep';
  let readMask = 0x00;
  let writeMask = 0x00;

  if (symbolOceanPass === true) {
    compare = 'not-equal';
    readMask = 0x01;
  } else if (symbolOceanPass === false) {
    compare = 'equal';
    readMask = 0x01;
  } else if (mode === 'write-mask') {
    passOp = 'replace';
    writeMask = 0x01;
  } else if (mode === 'clear-mask') {
    passOp = 'zero';
    writeMask = 0xff;
  } else if (mode === 'test-mask') {
    compare = 'equal';
    readMask = 0x01;
  } else if (mode === 'write-water-mask') {
    compare = 'equal';
    passOp = 'replace';
    readMask = 0x01;
    writeMask = 0x02;
  } else if (mode === 'test-water-mask') {
    compare = 'equal';
    readMask = 0x03;
  }

  const face = { compare, failOp: 'keep', depthFailOp: 'keep', passOp };
  return {
    format: 'depth24plus-stencil8',
    depthWriteEnabled: false,
    depthCompare: 'always',
    stencilFront: face,
    stencilBack: face,
    stencilReadMask: readMask,
    stencilWriteMask: writeMask,
  };
}
