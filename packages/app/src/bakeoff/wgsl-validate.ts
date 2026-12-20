import commonWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/common.wgsl?raw';
import cityLineWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/city_line.wgsl?raw';
import cityLinePullWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/city_line_pull.wgsl?raw';
import cityPolygonWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/city_polygon.wgsl?raw';
import computeCullLabelsWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/compute_cull_labels.wgsl?raw';
import computeTerrainWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/compute_terrain.wgsl?raw';
import lineWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/line.wgsl?raw';
import linePullWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/line_pull.wgsl?raw';
import polygonWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/polygon.wgsl?raw';
import postprocessWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/postprocess.wgsl?raw';
import postprocessStandaloneWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/postprocess_standalone.wgsl?raw';
import riverWaterWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/river_water.wgsl?raw';
import symbolWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/symbol.wgsl?raw';
import terrainHillshadeWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/terrain_hillshade.wgsl?raw';
import terrainParchmentWgsl from '../../../worldgen/crate/wasm/src/bakeoff_wgsl/terrain_parchment.wgsl?raw';
import type { WgslModuleValidation, WgslValidationResult } from './types.js';

interface MinimalGpuShaderModule {
  getCompilationInfo: () => Promise<{
    messages: ReadonlyArray<{ type: string; lineNum: number; linePos: number; message: string }>;
  }>;
}

interface MinimalGpuDevice {
  createShaderModule: (desc: { label: string; code: string }) => MinimalGpuShaderModule;
  destroy: () => void;
}

interface MinimalGpu {
  requestAdapter: () => Promise<{ requestDevice: () => Promise<MinimalGpuDevice> } | null>;
}

export const BAKEOFF_WGSL_MODULES: ReadonlyArray<{ name: string; code: string }> = [
  { name: 'terrain_hillshade.wgsl', code: `${commonWgsl}\n${terrainHillshadeWgsl}` },
  { name: 'terrain_parchment.wgsl', code: `${commonWgsl}\n${terrainParchmentWgsl}` },
  { name: 'polygon.wgsl', code: `${commonWgsl}\n${polygonWgsl}` },
  { name: 'river_water.wgsl', code: `${commonWgsl}\n${riverWaterWgsl}` },
  { name: 'line.wgsl', code: `${commonWgsl}\n${lineWgsl}` },
  { name: 'line_pull.wgsl', code: `${commonWgsl}\n${linePullWgsl}` },
  { name: 'city_polygon.wgsl', code: `${commonWgsl}\n${cityPolygonWgsl}` },
  { name: 'city_line.wgsl', code: `${commonWgsl}\n${cityLineWgsl}` },
  { name: 'city_line_pull.wgsl', code: `${commonWgsl}\n${cityLinePullWgsl}` },
  { name: 'symbol.wgsl', code: `${commonWgsl}\n${symbolWgsl}` },
  { name: 'postprocess.wgsl', code: `${commonWgsl}\n${postprocessWgsl}` },
  { name: 'postprocess_standalone.wgsl', code: postprocessStandaloneWgsl },
  { name: 'compute_terrain.wgsl', code: computeTerrainWgsl },
  { name: 'compute_cull_labels.wgsl', code: computeCullLabelsWgsl },
];

export async function validateBakeoffWgsl(): Promise<WgslValidationResult> {
  const gpu = (navigator as unknown as { gpu?: MinimalGpu }).gpu;
  if (!gpu) {
    return { supported: false, modules: [], error: 'navigator.gpu unavailable' };
  }
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    return { supported: false, modules: [], error: 'requestAdapter() returned null' };
  }
  const device = await adapter.requestDevice();
  const modules: WgslModuleValidation[] = [];
  try {
    for (const entry of BAKEOFF_WGSL_MODULES) {
      const mod = device.createShaderModule({ label: entry.name, code: entry.code });
      const info = await mod.getCompilationInfo();
      const errors = info.messages
        .filter((m) => m.type === 'error')
        .map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
      const warnings = info.messages
        .filter((m) => m.type === 'warning')
        .map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
      modules.push({ name: entry.name, ok: errors.length === 0, errors, warnings });
    }
  } finally {
    device.destroy();
  }
  return { supported: true, modules };
}
