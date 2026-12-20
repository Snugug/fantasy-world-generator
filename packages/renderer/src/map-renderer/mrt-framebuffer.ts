// `mapRendererEnsureMrtFramebuffer`, `mapRendererResolveMrtFramebuffer`, `mapRendererDisposeMrtResources`.
import type { MapRenderer } from './map-renderer.js';

function createRgba8TargetTexture(
  gl: WebGL2RenderingContext,
  rgba8: number,
  width: number,
  height: number,
): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, rgba8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function attachMultisampleRenderbuffer(
  gl: WebGL2RenderingContext,
  rb: WebGLRenderbuffer,
  renderbufferTarget: number,
  attachment: number,
  samples: number,
  internalFormat: number,
  width: number,
  height: number,
): void {
  gl.bindRenderbuffer(renderbufferTarget, rb);
  gl.renderbufferStorageMultisample(renderbufferTarget, samples, internalFormat, width, height);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, renderbufferTarget, rb);
}

/**
 * Allocates 4x MSAA MRT renderbuffers when supported by WebGL2 so hardware antialiasing stays
 * active even when post-processing passes are enabled (eliminating z8-z9 lake stippling &
 * thin-line aliasing).
 */
function tryAllocateMsaaMrtTarget(
  self: MapRenderer,
  width: number,
  height: number,
  rgba8: number,
  renderbufferTarget: number,
  depth24Stencil8: number,
  depthStencilAttach: number,
): void {
  const { gl } = self;
  const maxSamples =
    typeof gl.getParameter === 'function' ? Number(gl.getParameter(gl.MAX_SAMPLES ?? 0x8d57) ?? 0) : 0;
  if (
    maxSamples <= 1 ||
    typeof gl.renderbufferStorageMultisample !== 'function' ||
    typeof gl.blitFramebuffer !== 'function' ||
    typeof gl.createRenderbuffer !== 'function'
  ) {
    return;
  }

  const samples = Math.min(4, maxSamples);
  const msaaFbo = gl.createFramebuffer();
  const colorRb = gl.createRenderbuffer();
  const auxRb = gl.createRenderbuffer();
  const dsRb = gl.createRenderbuffer();
  if (!msaaFbo || !colorRb || !auxRb || !dsRb) {
    if (msaaFbo) gl.deleteFramebuffer(msaaFbo);
    if (colorRb) gl.deleteRenderbuffer(colorRb);
    if (auxRb) gl.deleteRenderbuffer(auxRb);
    if (dsRb) gl.deleteRenderbuffer(dsRb);
    return;
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, msaaFbo);
  attachMultisampleRenderbuffer(gl, colorRb, renderbufferTarget, gl.COLOR_ATTACHMENT0, samples, rgba8, width, height);
  attachMultisampleRenderbuffer(gl, auxRb, renderbufferTarget, gl.COLOR_ATTACHMENT1, samples, rgba8, width, height);
  attachMultisampleRenderbuffer(gl, dsRb, renderbufferTarget, depthStencilAttach, samples, depth24Stencil8, width, height);
  gl.bindRenderbuffer(renderbufferTarget, null);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

  const complete = gl.FRAMEBUFFER_COMPLETE ?? 0x8cd5;
  const status =
    typeof gl.checkFramebufferStatus === 'function'
      ? gl.checkFramebufferStatus(gl.FRAMEBUFFER)
      : complete;
  if (status === complete) {
    self.mrtMsaaFbo = msaaFbo;
    self.mrtMsaaColorRb = colorRb;
    self.mrtMsaaAuxRb = auxRb;
    self.mrtMsaaDepthStencilRb = dsRb;
    self.mrtMsaaSamples = samples;
    return;
  }

  gl.deleteFramebuffer(msaaFbo);
  gl.deleteRenderbuffer(colorRb);
  gl.deleteRenderbuffer(auxRb);
  gl.deleteRenderbuffer(dsRb);
}

/** Releases all MRT (MSAA + resolve + ping-pong) framebuffers, textures, and renderbuffers. */
export function mapRendererDisposeMrtResources(self: MapRenderer): void {
  const { gl } = self;
  if (self.mrtMsaaFbo) gl.deleteFramebuffer(self.mrtMsaaFbo);
  if (self.mrtMsaaColorRb) gl.deleteRenderbuffer?.(self.mrtMsaaColorRb);
  if (self.mrtMsaaAuxRb) gl.deleteRenderbuffer?.(self.mrtMsaaAuxRb);
  if (self.mrtMsaaDepthStencilRb) gl.deleteRenderbuffer?.(self.mrtMsaaDepthStencilRb);
  if (self.mrtFbo) gl.deleteFramebuffer(self.mrtFbo);
  if (self.mrtColorTex) gl.deleteTexture(self.mrtColorTex);
  if (self.mrtAuxTex) gl.deleteTexture(self.mrtAuxTex);
  if (self.mrtDepthStencilRb) gl.deleteRenderbuffer?.(self.mrtDepthStencilRb);
  if (self.pingPongFbo) gl.deleteFramebuffer(self.pingPongFbo);
  if (self.pingPongColorTex) gl.deleteTexture(self.pingPongColorTex);
  self.mrtMsaaFbo = null;
  self.mrtMsaaColorRb = null;
  self.mrtMsaaAuxRb = null;
  self.mrtMsaaDepthStencilRb = null;
  self.mrtMsaaSamples = 0;
  self.mrtFbo = null;
  self.mrtColorTex = null;
  self.mrtAuxTex = null;
  self.mrtDepthStencilRb = null;
  self.pingPongFbo = null;
  self.pingPongColorTex = null;
  self.mrtWidth = 0;
  self.mrtHeight = 0;
}

/**
 * Ensures the MRT scene framebuffer (with WebGL2 4x MSAA multisampled renderbuffers when supported,
 * cleanly falling back to single-sample textures when `MAX_SAMPLES <= 1`), its resolve target
 * textures (`mrtColorTex`, `mrtAuxTex`), and the post-process ping-pong target are allocated.
 */
export function mapRendererEnsureMrtFramebuffer(self: MapRenderer, width: number, height: number): void {
  if (self.mrtFbo && self.mrtWidth === width && self.mrtHeight === height) return;
  const { gl } = self;
  mapRendererDisposeMrtResources(self);

  const rgba8 = gl.RGBA8 ?? 0x8058;
  self.mrtColorTex = createRgba8TargetTexture(gl, rgba8, width, height);
  self.mrtAuxTex = createRgba8TargetTexture(gl, rgba8, width, height);
  self.mrtFbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, self.mrtFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, self.mrtColorTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, self.mrtAuxTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

  const renderbufferTarget = gl.RENDERBUFFER ?? 0x8d41;
  const depth24Stencil8 = gl.DEPTH24_STENCIL8 ?? 0x88f0;
  const depthStencilAttach = gl.DEPTH_STENCIL_ATTACHMENT ?? 0x821a;
  tryAllocateMsaaMrtTarget(
    self,
    width,
    height,
    rgba8,
    renderbufferTarget,
    depth24Stencil8,
    depthStencilAttach,
  );

  // Only attach a single-sample depth-stencil RB to `mrtFbo` when MSAA is unavailable;
  // otherwise `mrtFbo` is strictly a color blit resolve target and needs no depth-stencil RB.
  if (!self.mrtMsaaFbo) {
    const rb = gl.createRenderbuffer?.() ?? null;
    if (rb) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, self.mrtFbo);
      gl.bindRenderbuffer?.(renderbufferTarget, rb);
      gl.renderbufferStorage?.(renderbufferTarget, depth24Stencil8, width, height);
      gl.framebufferRenderbuffer?.(gl.FRAMEBUFFER, depthStencilAttach, renderbufferTarget, rb);
      gl.bindRenderbuffer?.(renderbufferTarget, null);
      self.mrtDepthStencilRb = rb;
    }
  }

  self.pingPongColorTex = createRgba8TargetTexture(gl, rgba8, width, height);
  self.pingPongFbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, self.pingPongFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, self.pingPongColorTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  self.mrtWidth = width;
  self.mrtHeight = height;
}

/** Resolves the 4x MSAA MRT renderbuffers into single-sample `mrtColorTex` and `mrtAuxTex` before post-processing. */
export function mapRendererResolveMrtFramebuffer(self: MapRenderer, width: number, height: number): void {
  if (!self.mrtMsaaFbo || !self.mrtFbo) return;
  const { gl } = self;
  if (typeof gl.blitFramebuffer !== 'function') return;
  const readFb = gl.READ_FRAMEBUFFER ?? 0x8ca8;
  const drawFb = gl.DRAW_FRAMEBUFFER ?? 0x8ca9;
  const none = gl.NONE ?? 0;

  gl.bindFramebuffer(readFb, self.mrtMsaaFbo);
  gl.bindFramebuffer(drawFb, self.mrtFbo);

  gl.readBuffer?.(gl.COLOR_ATTACHMENT0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, none]);
  gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);

  gl.readBuffer?.(gl.COLOR_ATTACHMENT1);
  gl.drawBuffers([none, gl.COLOR_ATTACHMENT1]);
  gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);

  gl.readBuffer?.(gl.COLOR_ATTACHMENT0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
