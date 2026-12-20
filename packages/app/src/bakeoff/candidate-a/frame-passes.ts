import type { BakeoffStyleId } from '../types.js';
import type { CachedRenderBundles } from './bundle-cache.js';
import { framebufferSize, type CameraViewState, type RenderSlot } from './camera.js';
import { UNIFIED_STENCIL_REF, type CandidateAPipelineBank } from './pipelines.js';
import type { SceneRenderTargets } from './render-targets.js';
import { getPostProcessKind, getThemeGlobals } from './theme-plan.js';

export interface AcquiredWebGpuContext {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly swapFormat: GPUTextureFormat;
  readonly float32Filterable: boolean;
}

/** Acquires high-performance WebGPU adapter + device (with optional `float32-filterable`) and configures the canvas. */
export async function acquireWebGpuContext(
  canvas: OffscreenCanvas,
): Promise<AcquiredWebGpuContext> {
  const gpu = (navigator as WorkerNavigator).gpu;
  if (!gpu) throw new Error('WebGPU (navigator.gpu) is unavailable in worker');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU requestAdapter() returned null');

  const float32Filterable = adapter.features.has('float32-filterable');
  const device = await adapter.requestDevice({
    label: 'candidate-a-device',
    requiredFeatures: float32Filterable ? ['float32-filterable'] : [],
  });
  const context = canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
  if (!context) {
    device.destroy();
    throw new Error('Failed to acquire OffscreenCanvas WebGPU context');
  }

  const swapFormat = gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format: swapFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    alphaMode: 'opaque',
  });
  return { device, context, swapFormat, float32Filterable };
}

export interface FramePassParams {
  readonly styleId: BakeoffStyleId;
  readonly cam: CameraViewState;
  readonly slots: ReadonlyArray<RenderSlot>;
  readonly bundles: CachedRenderBundles;
  readonly targets: SceneRenderTargets;
  readonly pipelines: CandidateAPipelineBank;
  readonly frameBindGroup: GPUBindGroup;
  readonly emptyBindGroup: GPUBindGroup;
  readonly encoder: GPUCommandEncoder;
  readonly swapTex: GPUTexture;
}

/** Encodes the 4x MSAA MRT scene pass (replaying cached `GPURenderBundle`s) + direct post-process pass. */
export function encodeFramePasses(p: FramePassParams): void {
  const { width: fbW, height: fbH } = framebufferSize(p.cam);
  const bg = getThemeGlobals(p.styleId).backgroundColor;
  const scenePass = p.encoder.beginRenderPass({
    label: 'rp-scene-mrt-4x',
    colorAttachments: [
      {
        view: p.targets.msaaColorView,
        resolveTarget: p.targets.resolveColorView,
        clearValue: { r: bg[0], g: bg[1], b: bg[2], a: bg[3] },
        loadOp: 'clear',
        storeOp: 'discard',
      },
      {
        view: p.targets.msaaAuxView,
        resolveTarget: p.targets.resolveAuxView,
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: 'clear',
        storeOp: 'discard',
      },
    ],
    depthStencilAttachment: {
      view: p.targets.msaaDepthView,
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'discard',
      stencilClearValue: 0,
      stencilLoadOp: 'clear',
      stencilStoreOp: 'discard',
    },
  });
  scenePass.setViewport(0, 0, fbW, fbH, 0, 1);
  scenePass.setStencilReference(UNIFIED_STENCIL_REF);
  for (let i = 0; i < p.slots.length; i++) {
    const [sx, sy, sw, sh] = p.slots[i]!.scissor;
    scenePass.setScissorRect(sx, sy, sw, sh);
    scenePass.executeBundles([p.bundles.slotBundles[i]!]);
  }
  if (p.bundles.symbolBundle) {
    scenePass.setScissorRect(0, 0, fbW, fbH);
    scenePass.executeBundles([p.bundles.symbolBundle]);
  }
  scenePass.end();

  const postPass = p.encoder.beginRenderPass({
    label: 'rp-postprocess',
    colorAttachments: [
      {
        view: p.swapTex.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: bg[0], g: bg[1], b: bg[2], a: 1 },
      },
    ],
  });
  postPass.setPipeline(p.pipelines.getPostPipeline(getPostProcessKind(p.styleId)));
  postPass.setBindGroup(0, p.frameBindGroup);
  postPass.setBindGroup(1, p.emptyBindGroup);
  postPass.setBindGroup(2, p.targets.postBindGroup);
  postPass.draw(3, 1, 0, 0);
  postPass.end();
}
