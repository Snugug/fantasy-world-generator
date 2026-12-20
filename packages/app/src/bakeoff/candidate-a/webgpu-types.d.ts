/* Minimal local ambient WebGPU type declarations for Candidate A (no extra npm packages). */

interface GPUAdapterInfo {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
}

interface GPUSupportedLimits {
  readonly minUniformBufferOffsetAlignment: number;
  readonly maxComputeWorkgroupsPerDimension: number;
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
}

interface GPUAdapter {
  readonly features: ReadonlySet<string>;
  readonly limits: GPUSupportedLimits;
  readonly info?: GPUAdapterInfo;
  readonly isFallbackAdapter?: boolean;
  requestDevice(descriptor?: {
    label?: string;
    requiredFeatures?: string[];
    requiredLimits?: Record<string, number>;
  }): Promise<GPUDevice>;
}

interface GPU {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
}

type GPUTextureFormat =
  | 'r8unorm'
  | 'rgba8unorm'
  | 'bgra8unorm'
  | 'rgba32float'
  | 'depth24plus-stencil8';

type GPUCompareFunction = 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
type GPUStencilOperation = 'keep' | 'zero' | 'replace' | 'invert' | 'increment-clamp' | 'decrement-clamp' | 'increment-wrap' | 'decrement-wrap';

interface GPUCompilationMessage {
  readonly message: string;
  readonly type: 'error' | 'warning' | 'info';
  readonly lineNum: number;
  readonly linePos: number;
}

interface GPUShaderModule {
  getCompilationInfo(): Promise<{ readonly messages: ReadonlyArray<GPUCompilationMessage> }>;
}

interface GPUBuffer {
  readonly size: number;
  readonly usage: number;
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface GPUTextureView {}

interface GPUTexture {
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  createView(descriptor?: { label?: string; format?: GPUTextureFormat; dimension?: string }): GPUTextureView;
  destroy(): void;
}

interface GPUSampler {}
interface GPUBindGroupLayout {}
interface GPUPipelineLayout {}
interface GPUBindGroup {}
interface GPURenderPipeline {}
interface GPUComputePipeline {}
interface GPURenderBundle {}

interface GPUColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface GPURenderCommands {
  setPipeline(pipeline: GPURenderPipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup | null, dynamicOffsets?: Iterable<number>): void;
  setVertexBuffer(slot: number, buffer: GPUBuffer | null, offset?: number, size?: number): void;
  setIndexBuffer(buffer: GPUBuffer, indexFormat: 'uint16' | 'uint32', offset?: number, size?: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  drawIndexed(indexCount: number, instanceCount?: number, firstIndex?: number, baseVertex?: number, firstInstance?: number): void;
}

interface GPURenderBundleEncoder extends GPURenderCommands {
  finish(descriptor?: { label?: string }): GPURenderBundle;
}

interface GPURenderPassEncoder extends GPURenderCommands {
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  setStencilReference(reference: number): void;
  executeBundles(bundles: Iterable<GPURenderBundle>): void;
  end(): void;
}

interface GPUComputePassEncoder {
  setPipeline(pipeline: GPUComputePipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup | null, dynamicOffsets?: Iterable<number>): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}

interface GPUCommandBuffer {}

interface GPUCommandEncoder {
  beginComputePass(descriptor?: { label?: string }): GPUComputePassEncoder;
  beginRenderPass(descriptor: {
    label?: string;
    colorAttachments: ReadonlyArray<{
      view: GPUTextureView;
      resolveTarget?: GPUTextureView;
      clearValue?: GPUColor;
      loadOp: 'clear' | 'load';
      storeOp: 'store' | 'discard';
    } | null>;
    depthStencilAttachment?: {
      view: GPUTextureView;
      depthClearValue?: number;
      depthLoadOp?: 'clear' | 'load';
      depthStoreOp?: 'store' | 'discard';
      stencilClearValue?: number;
      stencilLoadOp?: 'clear' | 'load';
      stencilStoreOp?: 'store' | 'discard';
    };
  }): GPURenderPassEncoder;
  copyTextureToBuffer(
    source: { texture: GPUTexture; origin?: [number, number, number] },
    destination: { buffer: GPUBuffer; offset?: number; bytesPerRow?: number; rowsPerImage?: number },
    copySize: [number, number, number],
  ): void;
  finish(descriptor?: { label?: string }): GPUCommandBuffer;
}

interface GPUQueue {
  submit(commandBuffers: Iterable<GPUCommandBuffer>): void;
  writeBuffer(
    buffer: GPUBuffer,
    bufferOffset: number,
    data: ArrayBufferLike | ArrayBufferView,
    dataOffset?: number,
    size?: number,
  ): void;
  writeTexture(
    destination: { texture: GPUTexture; origin?: [number, number, number] },
    data: ArrayBufferLike | ArrayBufferView,
    dataLayout: { offset?: number; bytesPerRow?: number; rowsPerImage?: number },
    size: [number, number, number],
  ): void;
  onSubmittedWorkDone(): Promise<void>;
}

interface GPUError {
  readonly message: string;
}

interface GPUDeviceLostInfo {
  readonly reason?: string;
  readonly message: string;
}

interface GPUUncapturedErrorEvent extends Event {
  readonly error: GPUError;
}

interface GPUDevice extends EventTarget {
  readonly queue: GPUQueue;
  readonly limits: GPUSupportedLimits;
  readonly features: ReadonlySet<string>;
  readonly lost: Promise<GPUDeviceLostInfo>;
  createShaderModule(descriptor: { label?: string; code: string }): GPUShaderModule;
  createBuffer(descriptor: { label?: string; size: number; usage: number; mappedAtCreation?: boolean }): GPUBuffer;
  createTexture(descriptor: {
    label?: string;
    size: [number, number] | [number, number, number];
    sampleCount?: number;
    format: GPUTextureFormat;
    usage: number;
  }): GPUTexture;
  createSampler(descriptor?: {
    label?: string;
    addressModeU?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
    addressModeV?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
    magFilter?: 'nearest' | 'linear';
    minFilter?: 'nearest' | 'linear';
  }): GPUSampler;
  createBindGroupLayout(descriptor: { label?: string; entries: ReadonlyArray<Record<string, unknown>> }): GPUBindGroupLayout;
  createPipelineLayout(descriptor: { label?: string; bindGroupLayouts: ReadonlyArray<GPUBindGroupLayout> }): GPUPipelineLayout;
  createBindGroup(descriptor: {
    label?: string;
    layout: GPUBindGroupLayout;
    entries: ReadonlyArray<{ binding: number; resource: unknown }>;
  }): GPUBindGroup;
  createRenderPipeline(descriptor: Record<string, unknown>): GPURenderPipeline;
  createComputePipeline(descriptor: Record<string, unknown>): GPUComputePipeline;
  createRenderBundleEncoder(descriptor: {
    label?: string;
    colorFormats: ReadonlyArray<GPUTextureFormat | null>;
    depthStencilFormat?: GPUTextureFormat;
    sampleCount?: number;
  }): GPURenderBundleEncoder;
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoder;
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<GPUError | null>;
  destroy(): void;
}

interface GPUCanvasContext {
  configure(configuration: {
    device: GPUDevice;
    format: GPUTextureFormat;
    usage?: number;
    alphaMode?: 'opaque' | 'premultiplied';
  }): void;
  unconfigure(): void;
  getCurrentTexture(): GPUTexture;
}

declare var GPUBufferUsage: {
  readonly MAP_READ: number;
  readonly MAP_WRITE: number;
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly INDEX: number;
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly STORAGE: number;
  readonly INDIRECT: number;
  readonly QUERY_RESOLVE: number;
};

declare var GPUTextureUsage: {
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly STORAGE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};

declare var GPUShaderStage: {
  readonly VERTEX: number;
  readonly FRAGMENT: number;
  readonly COMPUTE: number;
};

declare var GPUColorWrite: {
  readonly RED: number;
  readonly GREEN: number;
  readonly BLUE: number;
  readonly ALPHA: number;
  readonly ALL: number;
};

declare var GPUMapMode: {
  readonly READ: number;
  readonly WRITE: number;
};

interface WorkerNavigator {
  readonly gpu?: GPU;
}
