// `mapRendererApplyStencilMode`, `mapRendererApplyProgramUniforms`.
import type { StencilMode } from '../style-spec.js';
import type { MapRenderer } from './map-renderer.js';

/** `MapRenderer.applyStencilMode`. */
export function mapRendererApplyStencilMode(self: MapRenderer, mode?: StencilMode): void {
  const { gl } = self;
  const stencilCap = gl.STENCIL_TEST ?? 0x0b90;
  const always = gl.ALWAYS ?? 0x0207;
  const equal = gl.EQUAL ?? 0x0202;
  const keep = gl.KEEP ?? 0x1e00;
  const replace = gl.REPLACE ?? 0x1e01;

  if (mode === 'write-mask') {
    gl.enable(stencilCap);
    gl.stencilFunc?.(always, 0x01, 0xff);
    gl.stencilOp?.(keep, keep, replace);
    gl.stencilMask?.(0xff);
  } else if (mode === 'clear-mask') {
    gl.enable(stencilCap);
    gl.stencilFunc?.(always, 0x00, 0xff);
    gl.stencilOp?.(keep, keep, replace);
    gl.stencilMask?.(0xff);
  } else if (mode === 'test-mask') {
    // Test bit 0 (landmass) only so river pixels that also set bit 1 (0x03) still pass land layers.
    gl.enable(stencilCap);
    gl.stencilFunc?.(equal, 0x01, 0x01);
    gl.stencilOp?.(keep, keep, keep);
    gl.stencilMask?.(0x00);
  } else if (mode === 'write-water-mask') {
    // Pass where landmass bit 0 == 1 and set bit 1 (0x02) -> stencil becomes 0x03 on river water.
    gl.enable(stencilCap);
    gl.stencilFunc?.(equal, 0x03, 0x01);
    gl.stencilOp?.(keep, keep, replace);
    gl.stencilMask?.(0x02);
  } else if (mode === 'test-water-mask') {
    // Clip waterfalls strictly inside rendered river water pixels (landmass bit 0 | river bit 1 == 0x03).
    gl.enable(stencilCap);
    gl.stencilFunc?.(equal, 0x03, 0x03);
    gl.stencilOp?.(keep, keep, keep);
    gl.stencilMask?.(0x00);
  } else {
    gl.disable?.(stencilCap);
  }
}

/** `MapRenderer.applyProgramUniforms`. */
export function mapRendererApplyProgramUniforms(self: MapRenderer, prog: WebGLProgram, globals?: Record<string, number | number[]>, uniforms?: Record<string, number | number[]>): void {
  const { gl } = self;
  let dirty = self.dirtyUniforms.get(prog);
  if (dirty && dirty.size > 0) {
    for (const [name, arity] of dirty) {
      if ((globals && name in globals) || (uniforms && name in uniforms)) continue;
      const loc = self.getUniformLocationCached(prog, name);
      if (loc) {
        if (arity === 1) gl.uniform1f(loc, 0);
        else if (arity === 2) gl.uniform2f(loc, 0, 0);
        else if (arity === 3) gl.uniform3f(loc, 0, 0, 0);
        else gl.uniform4f(loc, 0, 0, 0, 0);
      }
      dirty.delete(name);
    }
  }
  const writeMap = (map?: Record<string, number | number[]>) => {
    if (!map) return;
    for (const [name, val] of Object.entries(map)) {
      const loc = self.getUniformLocationCached(prog, name);
      if (!loc) continue;
      if (!dirty) {
        dirty = new Map();
        self.dirtyUniforms.set(prog, dirty);
      }
      if (typeof val === 'number') {
        gl.uniform1f(loc, val);
        dirty.set(name, 1);
      } else if (val.length === 2) {
        gl.uniform2f(loc, val[0]!, val[1]!);
        dirty.set(name, 2);
      } else if (val.length === 3) {
        gl.uniform3f(loc, val[0]!, val[1]!, val[2]!);
        dirty.set(name, 3);
      } else if (val.length === 4) {
        gl.uniform4f(loc, val[0]!, val[1]!, val[2]!, val[3]!);
        dirty.set(name, 4);
      }
    }
  };
  writeMap(globals);
  writeMap(uniforms);
}
