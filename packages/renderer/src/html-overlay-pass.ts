import { compileGuardedProgram } from './shader-compiler.js';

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

/** Validates positive finite dimensions and rounds up to integer backing-store pixels. */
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

export class HtmlOverlayPass {
  private gl: WebGL2HtmlInCanvasLike;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private texWidth = 0;
  private texHeight = 0;
  private uploaded = false;
  private warnedUploadError = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl as WebGL2HtmlInCanvasLike;
    this.initGpuResources();
  }

  private initGpuResources(): void {
    const { gl } = this;
    const compiled = compileGuardedProgram(
      gl,
      'html-overlay-pass',
      OVERLAY_VERT_GLSL,
      OVERLAY_FRAG_GLSL,
      OVERLAY_VERT_GLSL,
      OVERLAY_FRAG_GLSL,
    );
    this.program = compiled.program;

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

  private resolveElementDimensions(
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

  syncElement(canvas: HTMLCanvasElement, element: HTMLElement): boolean {
    const htmlCanvas = canvas as HtmlInCanvasLike;
    const { gl } = this;
    if (typeof gl.texElementSubImage2D !== 'function') {
      return false;
    }

    const dims = this.resolveElementDimensions(htmlCanvas, element);
    if (!dims) {
      return false;
    }
    const { width, height } = dims;

    if (!this.texture) {
      this.texture = gl.createTexture();
    }
    if (!this.texture) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.texWidth !== width || this.texHeight !== height) {
      this.uploaded = false;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        width,
        height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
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
        console.warn('[HtmlOverlayPass] texElementSubImage2D copy failed:', err);
      }
      return false;
    }
  }

  draw(
    placement: HtmlOverlayPlacement,
    viewportCssWidth: number,
    viewportCssHeight: number,
  ): void {
    if (!this.hasTexture() || !this.program || !this.vao) return;
    if (
      !Number.isFinite(viewportCssWidth) ||
      !Number.isFinite(viewportCssHeight) ||
      !Number.isFinite(placement.screenX) ||
      !Number.isFinite(placement.screenY) ||
      !Number.isFinite(placement.cssWidth) ||
      !Number.isFinite(placement.cssHeight) ||
      viewportCssWidth <= 0 ||
      viewportCssHeight <= 0 ||
      placement.cssWidth <= 0 ||
      placement.cssHeight <= 0
    ) {
      return;
    }

    const { gl } = this;
    const anchorY =
      placement.anchorY !== undefined && Number.isFinite(placement.anchorY)
        ? placement.anchorY
        : placement.cssHeight * 0.5;
    const x0 = ((placement.screenX - placement.cssWidth * 0.5) / viewportCssWidth) * 2 - 1;
    const x1 = ((placement.screenX + placement.cssWidth * 0.5) / viewportCssWidth) * 2 - 1;
    // Screen Y grows downward; NDC Y grows upward.
    const yBottom =
      1 - ((placement.screenY + (placement.cssHeight - anchorY)) / viewportCssHeight) * 2;
    const yTop = 1 - ((placement.screenY - anchorY) / viewportCssHeight) * 2;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform4f(gl.getUniformLocation(this.program, 'u_rectNdc'), x0, yBottom, x1, yTop);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_htmlTex'), 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  onContextLost(): void {
    this.program = null;
    this.vao = null;
    this.vbo = null;
    this.texture = null;
    this.texWidth = 0;
    this.texHeight = 0;
    this.uploaded = false;
  }

  onContextRestored(gl: WebGL2RenderingContext): void {
    this.gl = gl as WebGL2HtmlInCanvasLike;
    this.texWidth = 0;
    this.texHeight = 0;
    this.uploaded = false;
    this.initGpuResources();
  }

  destroy(): void {
    const { gl } = this;
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.program) gl.deleteProgram(this.program);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    this.onContextLost();
  }
}
