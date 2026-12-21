export interface HtmlOverlayPlacement {
  screenX: number;
  screenY: number;
  cssWidth: number;
  cssHeight: number;
  /** Vertical anchor offset in CSS pixels from the top of the overlay element; defaults to cssHeight / 2. */
  anchorY?: number;
}

interface CanvasElementImageLike {
  readonly width?: number;
  readonly height?: number;
  close?: () => void;
}

interface ElementImageSizeLike {
  readonly width?: number;
  readonly height?: number;
}

interface HtmlInCanvasLike extends HTMLCanvasElement {
  requestPaint?: () => void;
  captureElementImage?: (element: Element) => CanvasElementImageLike;
  getElementImageDefaultSize?: (element: Element) => ElementImageSizeLike;
}

interface WebGL2HtmlInCanvasLike extends WebGL2RenderingContext {
  texElementSubImage2D?: (
    target: GLenum,
    level: GLint,
    xoffset: GLint,
    yoffset: GLint,
    element: Element,
    options?: { width?: number; height?: number },
  ) => void;
}

const OVERLAY_VERT_GLSL = `#version 300 es
layout(location = 0) in vec2 a_uv;
uniform vec4 u_rectNdc;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_uv.x, 1.0 - a_uv.y);
  vec2 ndc = mix(u_rectNdc.xy, u_rectNdc.zw, a_uv);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const OVERLAY_FRAG_GLSL = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_htmlTex;
out vec4 outColor;
void main() {
  outColor = texture(u_htmlTex, v_uv);
}
`;

function toPositiveCeilSize(
  width: unknown,
  height: unknown,
): { width: number; height: number } | null {
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { width: Math.ceil(width), height: Math.ceil(height) };
}

function compileOverlayProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!vs || !fs) return null;
  gl.shaderSource(vs, OVERLAY_VERT_GLSL);
  gl.compileShader(vs);
  gl.shaderSource(fs, OVERLAY_FRAG_GLSL);
  gl.compileShader(fs);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function resolveElementDimensions(
  htmlCanvas: HtmlInCanvasLike,
  element: HTMLElement,
): { width: number; height: number } | null {
  if (typeof htmlCanvas.captureElementImage === 'function') {
    let elementImage: CanvasElementImageLike | undefined;
    try {
      elementImage = htmlCanvas.captureElementImage(element);
    } catch {
      htmlCanvas.requestPaint?.();
      return null;
    }
    try {
      const captured = toPositiveCeilSize(elementImage?.width, elementImage?.height);
      if (captured) return captured;
    } finally {
      elementImage?.close?.();
    }
  }
  if (typeof htmlCanvas.getElementImageDefaultSize === 'function') {
    try {
      const defaultSize = htmlCanvas.getElementImageDefaultSize(element);
      return toPositiveCeilSize(defaultSize?.width, defaultSize?.height);
    } catch {
      htmlCanvas.requestPaint?.();
      return null;
    }
  }
  return null;
}

/**
 * Standalone transparent WebGL2 overlay helper for Chrome 157+ HTML-in-Canvas (`content="drawable"`).
 * Renders only the single `.map-focus-badge` DOM element via `captureElementImage` + `texElementSubImage2D`.
 */
export class HtmlFocusOverlay {
  private readonly canvas: HtmlInCanvasLike;
  private gl: WebGL2HtmlInCanvasLike | null = null;
  private program: WebGLProgram | null = null;
  private rectNdcLoc: WebGLUniformLocation | null = null;
  private htmlTexLoc: WebGLUniformLocation | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private texWidth = 0;
  private texHeight = 0;
  private uploaded = false;
  private contextLost = false;
  private warnedUploadError = false;
  private placement: HtmlOverlayPlacement | null = null;
  private readonly handleContextLost: (e: Event) => void;
  private readonly handleContextRestored: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas as HtmlInCanvasLike;
    this.handleContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      this.clearGpuHandles();
    };
    this.handleContextRestored = () => {
      this.contextLost = false;
      this.initGpuResources();
    };
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (gl) {
      this.gl = gl as WebGL2HtmlInCanvasLike;
      this.initGpuResources();
    }
  }

  private clearGpuHandles(): void {
    this.program = null;
    this.rectNdcLoc = null;
    this.htmlTexLoc = null;
    this.vao = null;
    this.vbo = null;
    this.texture = null;
    this.texWidth = 0;
    this.texHeight = 0;
    this.uploaded = false;
  }

  private initGpuResources(): void {
    const gl = this.gl;
    if (!gl) return;
    this.program = compileOverlayProgram(gl);
    if (!this.program) return;
    this.rectNdcLoc = gl.getUniformLocation(this.program, 'u_rectNdc');
    this.htmlTexLoc = gl.getUniformLocation(this.program, 'u_htmlTex');

    const quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
  }

  hasTexture(): boolean {
    return this.uploaded && this.texture !== null && this.texWidth > 0 && this.texHeight > 0;
  }

  setPlacement(placement: HtmlOverlayPlacement | null): void {
    this.placement = placement;
  }

  syncElement(element: HTMLElement): boolean {
    const gl = this.gl;
    if (!gl || this.contextLost || typeof gl.texElementSubImage2D !== 'function') return false;

    const dims = resolveElementDimensions(this.canvas, element);
    if (!dims) return false;
    const { width, height } = dims;

    if (!this.texture) this.texture = gl.createTexture();
    if (!this.texture) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.texWidth !== width || this.texHeight !== height) {
      this.uploaded = false;
      // Mutable texImage2D(RGBA8, null) reserves GPU storage without clearing on steady-size updates.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.texWidth = width;
      this.texHeight = height;
    }

    try {
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, element, { width, height });
      this.uploaded = true;
      return true;
    } catch (err) {
      if (!this.warnedUploadError) {
        this.warnedUploadError = true;
        console.warn('[HtmlFocusOverlay] texElementSubImage2D copy failed:', err);
      }
      return false;
    }
  }

  clear(): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  render(viewportCssWidth?: number, viewportCssHeight?: number): void {
    const gl = this.gl;
    if (!gl || this.contextLost) return;
    this.clear();

    const p = this.placement;
    if (!p || !this.hasTexture() || !this.program || !this.vao) return;
    const vw = viewportCssWidth ?? (this.canvas.clientWidth || this.canvas.width);
    const vh = viewportCssHeight ?? (this.canvas.clientHeight || this.canvas.height);
    if (
      !Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0 ||
      !Number.isFinite(p.screenX) || !Number.isFinite(p.screenY) ||
      !Number.isFinite(p.cssWidth) || !Number.isFinite(p.cssHeight) ||
      p.cssWidth <= 0 || p.cssHeight <= 0
    ) {
      return;
    }

    const anchorY = p.anchorY !== undefined && Number.isFinite(p.anchorY) ? p.anchorY : p.cssHeight * 0.5;
    const x0 = ((p.screenX - p.cssWidth * 0.5) / vw) * 2 - 1;
    const x1 = ((p.screenX + p.cssWidth * 0.5) / vw) * 2 - 1;
    const yBottom = 1 - ((p.screenY + (p.cssHeight - anchorY)) / vh) * 2;
    const yTop = 1 - ((p.screenY - anchorY) / vh) * 2;

    gl.disable(gl.BLEND);
    gl.useProgram(this.program);
    gl.uniform4f(this.rectNdcLoc, x0, yBottom, x1, yTop);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.htmlTexLoc, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  destroy(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    const gl = this.gl;
    if (gl && !this.contextLost) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.program) gl.deleteProgram(this.program);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.vbo) gl.deleteBuffer(this.vbo);
    }
    this.placement = null;
    this.clearGpuHandles();
    this.gl = null;
  }
}
