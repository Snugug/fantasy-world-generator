/** Shared WebGL2 mock constants and validation helpers for renderer unit tests. */

export const WEBGL2_CONSTANTS = {
  VERTEX_SHADER: 0x8b31,
  FRAGMENT_SHADER: 0x8b30,
  COMPILE_STATUS: 0x8b81,
  LINK_STATUS: 0x8b82,
  ARRAY_BUFFER: 0x8892,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  STATIC_DRAW: 0x88e4,
  FLOAT: 0x1406,
  UNSIGNED_INT: 0x1405,
  TRIANGLES: 0x0004,
  TEXTURE_2D: 0x0de1,
  TEXTURE0: 0x84c0,
  TEXTURE1: 0x84c1,
  NONE: 0x0000,
  BACK: 0x0405,
  RGBA32F: 0x8814,
  RGBA8: 0x8058,
  RGBA: 0x1908,
  R8: 0x8229,
  RED: 0x1903,
  UNSIGNED_BYTE: 0x1401,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  CLAMP_TO_EDGE: 0x812f,
  TEXTURE_MIN_FILTER: 0x2801,
  TEXTURE_MAG_FILTER: 0x2800,
  TEXTURE_WRAP_S: 0x2802,
  TEXTURE_WRAP_T: 0x2803,
  BLEND: 0x0be2,
  STENCIL_TEST: 0x0b90,
  SCISSOR_TEST: 0x0c11,
  SRC_ALPHA: 0x0302,
  ONE_MINUS_SRC_ALPHA: 0x0303,
  ONE: 1,
  COLOR_BUFFER_BIT: 0x4000,
  STENCIL_BUFFER_BIT: 0x0400,
  FRAMEBUFFER: 0x8d40,
  READ_FRAMEBUFFER: 0x8ca8,
  DRAW_FRAMEBUFFER: 0x8ca9,
  RENDERBUFFER: 0x8d41,
  DEPTH24_STENCIL8: 0x88f0,
  DEPTH_STENCIL_ATTACHMENT: 0x821a,
  ALWAYS: 0x0207,
  EQUAL: 0x0202,
  KEEP: 0x1e00,
  REPLACE: 0x1e01,
  COLOR: 0x1800,
  COLOR_ATTACHMENT0: 0x8ce0,
  COLOR_ATTACHMENT1: 0x8ce1,
  UNPACK_ALIGNMENT: 0x0cf5,
  MAX_SAMPLES: 0x8d57,
  FRAMEBUFFER_COMPLETE: 0x8cd5,
} as const;

export const WEBGL2_CORE_NOOPS = {
  getExtension: () => ({}),
  pixelStorei: () => {},
  createShader: () => ({ src: '' }),
  shaderSource: () => {},
  compileShader: () => {},
  getShaderParameter: () => true,
  getShaderInfoLog: () => '',
  deleteShader: () => {},
  createProgram: () => ({}),
  attachShader: () => {},
  linkProgram: () => {},
  getProgramParameter: () => true,
  getProgramInfoLog: () => '',
  deleteProgram: () => {},
  useProgram: () => {},
  getUniformLocation: (_prog: unknown, name: string) => ({ name }),
  uniform1i: () => {},
  uniform1f: () => {},
  uniform2f: () => {},
  uniform3f: () => {},
  uniform4f: () => {},
  uniformMatrix4fv: () => {},
  createVertexArray: () => ({}),
  bindVertexArray: () => {},
  deleteVertexArray: () => {},
  createBuffer: () => ({}),
  bindBuffer: () => {},
  bufferData: () => {},
  deleteBuffer: () => {},
  enableVertexAttribArray: () => {},
  vertexAttribPointer: () => {},
  createTexture: () => ({}),
  bindTexture: () => {},
  texImage2D: () => {},
  texParameteri: () => {},
  activeTexture: () => {},
  deleteTexture: () => {},
  createFramebuffer: () => ({}),
  bindFramebuffer: () => {},
  framebufferTexture2D: () => {},
  createRenderbuffer: () => ({}),
  bindRenderbuffer: () => {},
  renderbufferStorage: () => {},
  framebufferRenderbuffer: () => {},
  deleteRenderbuffer: () => {},
  drawBuffers: () => {},
  deleteFramebuffer: () => {},
  viewport: () => {},
  clearColor: () => {},
  clearStencil: () => {},
  clearBufferfv: () => {},
  clear: () => {},
  enable: () => {},
  disable: () => {},
  stencilFunc: () => {},
  stencilOp: () => {},
  stencilMask: () => {},
  blendFunc: () => {},
  drawArrays: () => {},
  drawElements: () => {},
};

export const WEBGL2_EXTRA_NOOPS = {
  texSubImage2D: () => {},
  renderbufferStorageMultisample: () => {},
  checkFramebufferStatus: () => WEBGL2_CONSTANTS.FRAMEBUFFER_COMPLETE,
  blitFramebuffer: () => {},
  scissor: () => {},
  blendFuncSeparate: () => {},
};

/** Structural check used by mock drivers: version header + balanced braces/parens. */
export function validateMockShaderSource(src: string): boolean {
  if (src.includes('BAD_GLSL') || !src.trimStart().startsWith('#version 300 es')) return false;
  let braces = 0;
  let parens = 0;
  for (const ch of src) {
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    if (braces < 0 || parens < 0) return false;
  }
  return braces === 0 && parens === 0;
}

/** Validates that every fragment shader `in` matches a vertex shader `out` of the same type. */
export function validateMockProgramShaders(shaders: ReadonlyArray<{ src: string }>): boolean {
  if (!shaders.every((sh) => validateMockShaderSource(sh.src))) return false;
  if (shaders.length !== 2) return true;
  const [vs, fs] = shaders;
  const vertOuts = new Map<string, string>();
  for (const m of vs!.src.matchAll(/^\s*out\s+(\w+)\s+(\w+)\s*;/gm)) {
    vertOuts.set(m[2]!, m[1]!);
  }
  for (const m of fs!.src.matchAll(/^\s*in\s+(\w+)\s+(\w+)\s*;/gm)) {
    if (vertOuts.get(m[2]!) !== m[1]!) return false;
  }
  return true;
}

/** Enforces the WebGL2 `drawBuffers` attachment-slot specification for default and user FBOs. */
export function validateWebGL2DrawBuffers(boundDrawFbo: unknown, bufs: number[]): void {
  if (boundDrawFbo === null) {
    if (
      bufs.length > 1 ||
      (bufs.length === 1 && bufs[0] !== WEBGL2_CONSTANTS.BACK && bufs[0] !== WEBGL2_CONSTANTS.NONE)
    ) {
      throw new Error(
        `GL_INVALID_OPERATION: drawBuffers invalid on default framebuffer: [${bufs.join(', ')}]`,
      );
    }
    return;
  }
  for (let i = 0; i < bufs.length; i++) {
    const b = bufs[i]!;
    if (b !== WEBGL2_CONSTANTS.NONE && b !== WEBGL2_CONSTANTS.COLOR_ATTACHMENT0 + i) {
      throw new Error(
        `GL_INVALID_OPERATION: drawBuffers[${i}] = 0x${b.toString(16)} must be NONE or COLOR_ATTACHMENT${i}`,
      );
    }
  }
}

export function createCanvasEventListeners() {
  const listeners = new Map<string, Array<(e: Event) => void>>();
  return {
    listeners,
    addEventListener: (type: string, fn: (e: Event) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => {
      const arr = listeners.get(type) ?? [];
      listeners.set(
        type,
        arr.filter((cb) => cb !== fn),
      );
    },
  };
}
