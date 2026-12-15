import { getDefaultShadersForPrimitive, POSTPROCESS_VERTEX_GLSL } from './default-shaders.js';
import type { MapStyleSpec, ShaderDiagnostic } from './style-spec.js';

export const SCENE_UNIFORMS_GLSL = `
uniform mat4 u_tileMatrix;
uniform vec3 u_tileCoord;
uniform float u_zoom;
uniform vec2 u_viewportSize;
uniform float u_pixelRatio;
uniform float u_time;
uniform float u_layerOpacity;
`;

function extractErrorLine(log: string): number | null {
  const match = log.match(/ERROR:\s*\d+:(\d+)/i);
  return match?.[1] !== undefined ? Number(match[1]) : null;
}

function tryCompileRaw(
  gl: WebGL2RenderingContext,
  passId: string,
  vertSrc: string,
  fragSrc: string,
): { program: WebGLProgram | null; diagnostic: ShaderDiagnostic | null } {
  const vs = gl.createShader(gl.VERTEX_SHADER)!;
  gl.shaderSource(vs, vertSrc);
  gl.compileShader(vs);

  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(fs, fragSrc);
  gl.compileShader(fs);

  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);

  // Only query link status (avoids 2 synchronous shader-compile pipeline stalls per program).
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    let diagnostic: ShaderDiagnostic;
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(vs) ?? 'Vertex shader compilation failed';
      diagnostic = { passId, stage: 'vertex', line: extractErrorLine(log), message: log };
    } else if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) ?? 'Fragment shader compilation failed';
      diagnostic = { passId, stage: 'fragment', line: extractErrorLine(log), message: log };
    } else {
      const log = gl.getProgramInfoLog(prog) ?? 'Program link failed';
      diagnostic = { passId, stage: 'link', line: null, message: log };
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    return { program: null, diagnostic };
  }

  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return { program: prog, diagnostic: null };
}

export function injectSceneHeader(glslSource: string): string {
  if (/uniform\s+mat4\s+u_tileMatrix\b/.test(glslSource)) return glslSource;
  if (glslSource.trimStart().startsWith('#version 300 es')) {
    return glslSource.replace(
      /#version 300 es\s*/,
      `#version 300 es\nprecision highp float;\n${SCENE_UNIFORMS_GLSL}\n`,
    );
  }
  return `#version 300 es\nprecision highp float;\n${SCENE_UNIFORMS_GLSL}\n${glslSource}`;
}

export function compileGuardedProgram(
  gl: WebGL2RenderingContext,
  passId: string,
  vertexSrc: string,
  fragmentSrc: string,
  fallbackVertexSrc: string,
  fallbackFragmentSrc: string,
): { program: WebGLProgram; usedFallback: boolean; diagnostic: ShaderDiagnostic | null } {
  const attempt = tryCompileRaw(gl, passId, injectSceneHeader(vertexSrc), injectSceneHeader(fragmentSrc));
  if (attempt.program) {
    return { program: attempt.program, usedFallback: false, diagnostic: null };
  }

  const fb = tryCompileRaw(
    gl,
    `${passId}:fallback`,
    injectSceneHeader(fallbackVertexSrc),
    injectSceneHeader(fallbackFragmentSrc),
  );
  if (!fb.program) {
    throw new Error(`Fatal: fallback shader failed to compile for ${passId}: ${fb.diagnostic?.message}`);
  }
  return { program: fb.program, usedFallback: true, diagnostic: attempt.diagnostic };
}

export function getLayerShaderSource(
  style: MapStyleSpec,
  targetId: string,
): { kind: 'layer' | 'postProcess'; vertex: string; fragment: string } | null {
  const layer = style.layers.find((l) => l.id === targetId);
  if (layer) {
    const defaults = getDefaultShadersForPrimitive(layer.primitive);
    return {
      kind: 'layer',
      vertex: layer.vertexShader ?? defaults.vertex,
      fragment: layer.fragmentShader ?? defaults.fragment,
    };
  }

  const pass = (style.postProcess ?? []).find((p) => p.id === targetId);
  if (pass) {
    return {
      kind: 'postProcess',
      vertex: POSTPROCESS_VERTEX_GLSL,
      fragment: pass.fragmentShader,
    };
  }

  return null;
}
