import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import { MSAA_SAMPLE_COUNT, type CandidateALayouts } from './pipelines.js';
import { alignBytesPerRow, stripRowPadding } from './uniforms.js';

export interface SceneRenderTargets {
  readonly width: number;
  readonly height: number;
  readonly msaaColorTex: GPUTexture;
  readonly msaaColorView: GPUTextureView;
  readonly msaaAuxTex: GPUTexture;
  readonly msaaAuxView: GPUTextureView;
  readonly msaaDepthTex: GPUTexture;
  readonly msaaDepthView: GPUTextureView;
  readonly resolveColorTex: GPUTexture;
  readonly resolveColorView: GPUTextureView;
  readonly resolveAuxTex: GPUTexture;
  readonly resolveAuxView: GPUTextureView;
  readonly postBindGroup: GPUBindGroup;
  readonly gpuBytes: number;
  destroy(): void;
}

export interface GlyphAtlasGpu {
  readonly texture: GPUTexture;
  readonly bindGroup: GPUBindGroup;
  readonly gpuBytes: number;
  destroy(): void;
}

function createTargetTex(
  device: GPUDevice,
  label: string,
  w: number,
  h: number,
  format: GPUTextureFormat,
  usage: number,
  sampleCount = 1,
): GPUTexture {
  return device.createTexture({ label, size: [w, h], sampleCount, format, usage });
}

/** Creates 4x MSAA MRT scene attachments + resolved single-sample textures for post-processing. */
export function createSceneRenderTargets(
  device: GPUDevice,
  layouts: CandidateALayouts,
  linearSampler: GPUSampler,
  width: number,
  height: number,
): SceneRenderTargets {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const ra = GPUTextureUsage.RENDER_ATTACHMENT;
  const rt = ra | GPUTextureUsage.TEXTURE_BINDING;
  const msaaColorTex = createTargetTex(device, 'tex-msaa-color', w, h, 'rgba8unorm', ra, MSAA_SAMPLE_COUNT);
  const msaaAuxTex = createTargetTex(device, 'tex-msaa-aux', w, h, 'rgba8unorm', ra, MSAA_SAMPLE_COUNT);
  const msaaDepthTex = createTargetTex(device, 'tex-msaa-depth-stencil', w, h, 'depth24plus-stencil8', ra, MSAA_SAMPLE_COUNT);
  const resolveColorTex = createTargetTex(device, 'tex-resolve-color', w, h, 'rgba8unorm', rt);
  const resolveAuxTex = createTargetTex(device, 'tex-resolve-aux', w, h, 'rgba8unorm', rt);

  const resolveColorView = resolveColorTex.createView({ label: 'view-resolve-color' });
  const resolveAuxView = resolveAuxTex.createView({ label: 'view-resolve-aux' });
  const postBindGroup = device.createBindGroup({
    label: 'bg-postprocess',
    layout: layouts.postProcessBgl,
    entries: [
      { binding: 0, resource: resolveColorView },
      { binding: 1, resource: resolveAuxView },
      { binding: 2, resource: linearSampler },
    ],
  });

  // 4x MSAA (color 4B + aux 4B + depth/stencil 4B) + resolved (color 4B + aux 4B) = 56 B/px.
  const gpuBytes = w * h * 56;
  return {
    width: w,
    height: h,
    msaaColorTex,
    msaaColorView: msaaColorTex.createView({ label: 'view-msaa-color' }),
    msaaAuxTex,
    msaaAuxView: msaaAuxTex.createView({ label: 'view-msaa-aux' }),
    msaaDepthTex,
    msaaDepthView: msaaDepthTex.createView({ label: 'view-msaa-depth' }),
    resolveColorTex,
    resolveColorView,
    resolveAuxTex,
    resolveAuxView,
    postBindGroup,
    gpuBytes,
    destroy(): void {
      msaaColorTex.destroy();
      msaaAuxTex.destroy();
      msaaDepthTex.destroy();
      resolveColorTex.destroy();
      resolveAuxTex.destroy();
    },
  };
}

/** Uploads the single-channel `R8` SDF glyph atlas texture (`r8unorm`). */
export function uploadGlyphAtlasTexture(
  device: GPUDevice,
  layouts: CandidateALayouts,
  linearSampler: GPUSampler,
  atlas: SdfGlyphAtlas,
): GlyphAtlasGpu {
  const texture = device.createTexture({
    label: 'tex-sdf-glyph-atlas',
    size: [atlas.width, atlas.height],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    atlas.alphaTexels,
    { bytesPerRow: atlas.width, rowsPerImage: atlas.height },
    [atlas.width, atlas.height, 1],
  );
  const bindGroup = device.createBindGroup({
    label: 'bg-symbol-atlas',
    layout: layouts.symbolAtlasBgl,
    entries: [
      { binding: 0, resource: texture.createView({ label: 'view-sdf-atlas' }) },
      { binding: 1, resource: linearSampler },
    ],
  });
  return {
    texture,
    bindGroup,
    gpuBytes: atlas.width * atlas.height,
    destroy(): void {
      texture.destroy();
    },
  };
}

/** Encodes a 256-byte-aligned `copyTextureToBuffer` readback and returns the staging buffer. */
export function encodeTextureReadback(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  texture: GPUTexture,
  width: number,
  height: number,
): { stagingBuffer: GPUBuffer; bytesPerRow: number } {
  const bytesPerRow = alignBytesPerRow(width, 4);
  const stagingBuffer = device.createBuffer({
    label: 'buf-capture-readback',
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  encoder.copyTextureToBuffer(
    { texture },
    { buffer: stagingBuffer, offset: 0, bytesPerRow, rowsPerImage: height },
    [width, height, 1],
  );
  return { stagingBuffer, bytesPerRow };
}

/** Maps a readback staging buffer, strips 256-byte row padding (and optional BGRA swizzle), and destroys it. */
export async function finishTextureReadback(
  stagingBuffer: GPUBuffer,
  width: number,
  height: number,
  bytesPerRow: number,
  format: GPUTextureFormat,
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  try {
    await stagingBuffer.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(stagingBuffer.getMappedRange());
    const rgba = stripRowPadding(mapped, width, height, bytesPerRow, format === 'bgra8unorm');
    stagingBuffer.unmap();
    return { width, height, rgba };
  } finally {
    stagingBuffer.destroy();
  }
}
