import type { MapStyleSpec } from '../map-style/types.js';

export interface StudioRendererTransport {
  post(message: unknown, transfer?: Transferable[]): void;
  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }>;
}

export interface StudioRendererClientOptions {
  /** Canvas transferred to `world.worker.ts` as an `OffscreenCanvas` for pure-Rust WebGL2 rendering. */
  renderCanvas: HTMLCanvasElement;
  /** Optional transparent `<canvas content="drawable">` overlay for native Chrome 157+ HTML-in-Canvas. */
  htmlOverlayCanvas?: HTMLCanvasElement | null;
  initialStyle: MapStyleSpec;
  transport: StudioRendererTransport;
  /** Invoked whenever in-flight frame or RTT tile pending count changes. */
  onPendingTilesChange?: (pendingCount: number) => void;
}

/** Returns a detached shallow copy of a `MapStyleSpec` so client mutations cannot alias caller state. */
export function cloneMapStyle(style: MapStyleSpec): MapStyleSpec {
  return {
    ...style,
    backgroundColor: [...style.backgroundColor] as [number, number, number, number],
    globals: style.globals ? { ...style.globals } : undefined,
    layers: style.layers.map((l) => ({ ...l, uniforms: l.uniforms ? { ...l.uniforms } : undefined })),
    postProcess: style.postProcess?.map((p) => ({ ...p, uniforms: p.uniforms ? { ...p.uniforms } : undefined })),
  };
}
