// `mapRendererRenderFrame`.
import type { PostProcessPassSpec } from '../style-spec.js';
import { AUX_CLEAR_ZERO } from './extract-symbol-boxes.js';
import { mapRendererEnsurePostProgram } from './map-renderer-patch-tile-layers.js';
import type { MapRenderer } from './map-renderer.js';
import { mapRendererResolveMrtFramebuffer } from './mrt-framebuffer.js';
import { prepareFrameTiles } from './prepare-frame-slots.js';
import { renderStyleLayers } from './render-layer-passes.js';

function beginScenePass(
  self: MapRenderer,
  width: number,
  height: number,
  hasPostPasses: boolean,
): void {
  const { gl } = self;
  if (hasPostPasses) {
    self.ensureMrtFramebuffer(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, self.mrtMsaaFbo ?? self.mrtFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  gl.viewport(0, 0, width, height);
  const bg = self.style.backgroundColor;
  gl.stencilMask?.(0xff);
  gl.clearStencil?.(0);
  gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
  gl.clear(gl.COLOR_BUFFER_BIT | (gl.STENCIL_BUFFER_BIT ?? 0x0400));
  if (hasPostPasses) {
    gl.clearBufferfv?.(gl.COLOR ?? 0x1800, 1, AUX_CLEAR_ZERO);
  }
  gl.enable(gl.BLEND);
  if (typeof gl.blendFuncSeparate === 'function') {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE ?? 1, gl.ONE_MINUS_SRC_ALPHA);
  } else {
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
}

function runPostProcessPasses(
  self: MapRenderer,
  activePostPasses: ReadonlyArray<PostProcessPassSpec>,
  width: number,
  height: number,
  dpr: number,
  nowMs: number,
): void {
  const { gl } = self;
  mapRendererResolveMrtFramebuffer(self, width, height);
  gl.disable?.(gl.BLEND);
  let inputColorTex = self.mrtColorTex;

  for (let i = 0; i < activePostPasses.length; i++) {
    const pass = activePostPasses[i]!;
    const isLast = i === activePostPasses.length - 1;
    const prog = self.postPrograms.get(pass.id) ?? mapRendererEnsurePostProgram(self, pass);

    if (isLast) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else {
      const targetFbo = inputColorTex === self.mrtColorTex ? self.pingPongFbo : self.mrtFbo;
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    }

    gl.viewport(0, 0, width, height);
    gl.useProgram(prog);
    gl.uniform2f(self.getUniformLocationCached(prog, 'u_viewportSize'), width, height);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_pixelRatio'), dpr);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_zoom'), self.camera.zoom);
    gl.uniform1f(self.getUniformLocationCached(prog, 'u_time'), nowMs * 0.001);
    self.applyProgramUniforms(prog, undefined, pass.uniforms);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputColorTex);
    gl.uniform1i(self.getUniformLocationCached(prog, 'u_sceneColorTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, self.mrtAuxTex);
    gl.uniform1i(self.getUniformLocationCached(prog, 'u_sceneAuxTex'), 1);

    gl.bindVertexArray(self.unitQuadVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);

    inputColorTex =
      inputColorTex === self.mrtColorTex ? self.pingPongColorTex : self.mrtColorTex;
  }
}

function drawHtmlFocusOverlay(self: MapRenderer, width: number, height: number): void {
  if (!self.htmlFocusPlacement || !self.htmlOverlayPass?.hasTexture()) return;
  self.gl.viewport(0, 0, width, height);
  self.htmlOverlayPass.draw(
    self.htmlFocusPlacement,
    self.camera.widthPx,
    self.camera.heightPx,
  );
}

/** `MapRenderer.renderFrame`. */
export function mapRendererRenderFrame(self: MapRenderer, nowMs: number): void {
  if (self.contextLost) return;
  const { gl } = self;
  const width = self.canvas.width || 800;
  const height = self.canvas.height || 600;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

  const tiles = prepareFrameTiles(self, width, height);
  const activePostPasses = (self.style.postProcess ?? []).filter((p) => p.enabled !== false);
  const hasPostPasses = activePostPasses.length > 0;
  beginScenePass(self, width, height, hasPostPasses);

  const cosLat = Math.max(0.15, Math.cos((self.camera.centerLat * Math.PI) / 180));
  const pxPerMeter =
    (512 * 2 ** self.camera.zoom) / (2 * Math.PI * self.planetRadiusMeters * cosLat);
  const scissorCap = gl.SCISSOR_TEST ?? 0x0c11;

  renderStyleLayers(self, tiles, {
    width,
    height,
    dpr,
    nowMs,
    pxPerMeter,
    scissorCap,
    hasPostPasses,
  });

  gl.disable?.(scissorCap);
  gl.disable?.(gl.STENCIL_TEST ?? 0x0b90);
  if (hasPostPasses) {
    runPostProcessPasses(self, activePostPasses, width, height, dpr, nowMs);
  }
  drawHtmlFocusOverlay(self, width, height);
}
