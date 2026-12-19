import type { StyleLayerSpec } from '../style-spec.js';
import { mapRendererEnsureLayerProgram } from './map-renderer-patch-tile-layers.js';
import type { MapRenderer } from './map-renderer.js';
import type { PreparedSlot } from './prepare-frame-slots.js';
import { bindLayerCommonUniforms, type FrameRenderContext } from './render-layer-passes.js';

const RAIL_PASSES = [4.0, 5.0, 6.0] as const;

export function isRailCompositeLayer(layer: StyleLayerSpec): boolean {
  return layer.primitive === 'line' && (layer.id === 'city-rail-tracks' || layer.id === 'rails');
}

interface ActiveRailLayer {
  layer: StyleLayerSpec;
  prog: WebGLProgram;
  roadPassLoc: WebGLUniformLocation | null;
  uTileMatrixLoc: WebGLUniformLocation | null;
  uTileCoordLoc: WebGLUniformLocation | null;
}

function collectActiveRailLayers(
  self: MapRenderer,
  layers: ReadonlyArray<StyleLayerSpec>,
  resolvedSlots: ReadonlyArray<PreparedSlot>,
): ActiveRailLayer[] {
  const active: ActiveRailLayer[] = [];
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li]!;
    if (layer.visible === false) continue;
    if (layer.minZoom !== undefined && self.camera.zoom < layer.minZoom) continue;
    if (layer.maxZoom !== undefined && self.camera.zoom > layer.maxZoom) continue;
    let hasAny = false;
    for (let i = 0; i < resolvedSlots.length; i++) {
      if (resolvedSlots[i]!.gpu.lines.has(layer.source)) {
        hasAny = true;
        break;
      }
    }
    if (!hasAny) continue;
    const prog = self.layerPrograms.get(layer.id) ?? mapRendererEnsureLayerProgram(self, layer);
    if (!prog) continue;
    active.push({
      layer,
      prog,
      roadPassLoc: self.getUniformLocationCached(prog, 'u_roadPass'),
      uTileMatrixLoc: self.getUniformLocationCached(prog, 'u_tileMatrix'),
      uTileCoordLoc: self.getUniformLocationCached(prog, 'u_tileCoord'),
    });
  }
  return active;
}

/**
 * Renders one or more adjacent railway line layers (`city-rail-tracks` and `rails`) in three
 * synchronized vertical Z-passes across all visible tiles:
 *   Pass 4.0: bridge stone decks and continuous fused ballast beds
 *   Pass 5.0: cross-ties / sleepers (strictly above ballast, strictly below steel)
 *   Pass 6.0: continuous steel running rails, frogs/crossings, tunnels, and buffer stops
 *
 * Executing each pass across both city and overworld rail layers before advancing to the next
 * prevents opaque ballast or sleepers from erasing crossing or converging rails at turnouts,
 * crossovers, scissors, diamonds, and station throat handoffs.
 */
export function renderRailLayerGroup(
  self: MapRenderer,
  layers: ReadonlyArray<StyleLayerSpec>,
  resolvedSlots: ReadonlyArray<PreparedSlot>,
  ctx: Pick<FrameRenderContext, 'dpr' | 'nowMs' | 'pxPerMeter' | 'scissorCap'>,
): void {
  const { gl } = self;
  const active = collectActiveRailLayers(self, layers, resolvedSlots);
  if (active.length === 0) return;

  gl.enable?.(ctx.scissorCap);
  for (let pi = 0; pi < RAIL_PASSES.length; pi++) {
    const passVal = RAIL_PASSES[pi]!;
    for (let ai = 0; ai < active.length; ai++) {
      const { layer, prog, roadPassLoc, uTileMatrixLoc, uTileCoordLoc } = active[ai]!;
      bindLayerCommonUniforms(self, prog, layer, ctx);
      if (roadPassLoc !== null) {
        gl.uniform1f(roadPassLoc, passVal);
      }
      for (let i = 0; i < resolvedSlots.length; i++) {
        const { dataCoord, gpu, sx, sy, sw, sh, mat } = resolvedSlots[i]!;
        const mesh = gpu.lines.get(layer.source);
        if (!mesh) continue;
        gl.scissor?.(sx, sy, sw, sh);
        gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
        gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
        gl.bindVertexArray(null);
      }
    }
  }
}
