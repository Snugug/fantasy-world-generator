import {
  clampLat,
  type GeoBounds,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type TileCoord,
} from '@fantasy-maps/core';

export { clampLat, lonLatToMercatorNormalized, mercatorNormalizedToLonLat };
export {
  lonLatToMercatorNormalized as lonLatToMercator,
  mercatorNormalizedToLonLat as mercatorToLonLat,
};
export type { GeoBounds, TileCoord };

export interface CameraState {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthPx: number;
  heightPx: number;
}

export interface ViewportInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const TILE_PX = 512;

export class ViewportCamera {
  public centerLon: number;
  public centerLat: number;
  public zoom: number;
  public widthPx: number;
  public heightPx: number;

  constructor(init: CameraState) {
    this.centerLon = init.centerLon;
    this.centerLat = clampLat(init.centerLat);
    this.zoom = Math.max(0, Math.min(20, init.zoom));
    this.widthPx = Math.max(1, init.widthPx);
    this.heightPx = Math.max(1, init.heightPx);
  }

  private worldPixels(): number {
    return TILE_PX * 2 ** this.zoom;
  }

  resize(widthPx: number, heightPx: number): void {
    this.widthPx = Math.max(1, widthPx);
    this.heightPx = Math.max(1, heightPx);
  }

  centerAt(lon: number, lat: number, zoom?: number): void {
    this.centerLon = Math.max(-180, Math.min(180, lon));
    this.centerLat = clampLat(lat);
    if (zoom !== undefined && Number.isFinite(zoom)) {
      this.zoom = Math.max(1, Math.min(20, zoom));
    }
  }

  centerAtInInsets(
    lon: number,
    lat: number,
    insets: Partial<ViewportInsets> = {},
    zoom?: number,
  ): void {
    if (zoom !== undefined && Number.isFinite(zoom)) {
      this.zoom = Math.max(1, Math.min(20, zoom));
    }
    const top = Math.max(0, insets.top ?? 0);
    const right = Math.max(0, insets.right ?? 0);
    const bottom = Math.max(0, insets.bottom ?? 0);
    const left = Math.max(0, insets.left ?? 0);
    const safeLon = Math.max(-180, Math.min(180, lon));
    const safeLat = clampLat(lat);
    const [targetNx, targetNy] = lonLatToMercatorNormalized(safeLon, safeLat);
    const worldPx = this.worldPixels();
    const centerNx = Math.min(1, Math.max(0, targetNx - ((left - right) * 0.5) / worldPx));
    const centerNy = Math.min(
      1 - 1e-7,
      Math.max(1e-7, targetNy - ((top - bottom) * 0.5) / worldPx),
    );
    const [centerLon, centerLat] = mercatorNormalizedToLonLat(centerNx, centerNy);
    this.centerLon = Math.max(-180, Math.min(180, centerLon));
    this.centerLat = clampLat(centerLat);
  }

  fitBounds(bounds: GeoBounds, paddingPx: number = 32): void {
    this.centerLon = (bounds.minLon + bounds.maxLon) * 0.5;
    this.centerLat = clampLat((bounds.minLat + bounds.maxLat) * 0.5);
    const [nx0, ny1] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny0] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    const spanX = Math.max(1e-6, Math.abs(nx1 - nx0));
    const spanY = Math.max(1e-6, Math.abs(ny1 - ny0));
    const availW = Math.max(64, this.widthPx - paddingPx * 2);
    const availH = Math.max(64, this.heightPx - paddingPx * 2);
    const zX = Math.log2(availW / (TILE_PX * spanX));
    const zY = Math.log2(availH / (TILE_PX * spanY));
    this.zoom = Math.max(1, Math.min(18, Math.min(zX, zY)));
  }

  fitBoundsInInsets(bounds: GeoBounds, insets: Partial<ViewportInsets> = {}): void {
    const top = Math.max(0, insets.top ?? 24);
    const right = Math.max(0, insets.right ?? 24);
    const bottom = Math.max(0, insets.bottom ?? 24);
    const left = Math.max(0, insets.left ?? 24);
    const availW = Math.max(64, this.widthPx - left - right);
    const availH = Math.max(64, this.heightPx - top - bottom);

    const [nx0, ny1] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny0] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    const spanX = Math.max(1e-6, Math.abs(nx1 - nx0));
    const spanY = Math.max(1e-6, Math.abs(ny1 - ny0));
    const zX = Math.log2(availW / (TILE_PX * spanX));
    const zY = Math.log2(availH / (TILE_PX * spanY));
    this.zoom = Math.max(1, Math.min(18, Math.min(zX, zY)));

    const midNx = (nx0 + nx1) * 0.5;
    const midNy = (ny0 + ny1) * 0.5;
    const worldPx = TILE_PX * 2 ** this.zoom;
    const centerNx = Math.min(1, Math.max(0, midNx - ((left - right) * 0.5) / worldPx));
    const centerNy = Math.min(
      1 - 1e-7,
      Math.max(1e-7, midNy - ((top - bottom) * 0.5) / worldPx),
    );
    const [lon, lat] = mercatorNormalizedToLonLat(centerNx, centerNy);
    this.centerLon = Math.max(-180, Math.min(180, lon));
    this.centerLat = clampLat(lat);
  }

  panPixels(dxPx: number, dyPx: number): void {
    const wp = this.worldPixels();
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const nx = Math.min(1, Math.max(0, cx - dxPx / wp));
    const ny = Math.min(1 - 1e-7, Math.max(1e-7, cy - dyPx / wp));
    const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
    this.centerLon = lon;
    this.centerLat = clampLat(lat);
  }

  zoomAtScreenPoint(deltaZoom: number, screenX: number, screenY: number): void {
    const [anchorLon, anchorLat] = this.screenToLonLat(screenX, screenY);
    this.zoom = Math.max(1, Math.min(20, this.zoom + deltaZoom));
    const wp = this.worldPixels();
    const [ax, ay] = lonLatToMercatorNormalized(anchorLon, anchorLat);
    const offsetNx = (screenX - this.widthPx * 0.5) / wp;
    const offsetNy = (screenY - this.heightPx * 0.5) / wp;
    const [lon, lat] = mercatorNormalizedToLonLat(
      Math.min(1, Math.max(0, ax - offsetNx)),
      Math.min(1 - 1e-7, Math.max(1e-7, ay - offsetNy)),
    );
    this.centerLon = lon;
    this.centerLat = clampLat(lat);
  }

  screenToLonLat(screenX: number, screenY: number): [number, number] {
    const wp = this.worldPixels();
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const nx = cx + (screenX - this.widthPx * 0.5) / wp;
    const ny = Math.min(1 - 1e-7, Math.max(1e-7, cy + (screenY - this.heightPx * 0.5) / wp));
    return mercatorNormalizedToLonLat(nx, ny);
  }

  lonLatToScreen(lon: number, lat: number): [number, number] {
    const wp = this.worldPixels();
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const [nx, ny] = lonLatToMercatorNormalized(lon, clampLat(lat));
    return [(nx - cx) * wp + this.widthPx * 0.5, (ny - cy) * wp + this.heightPx * 0.5];
  }

  visibleTiles(maxTileZoom: number = 20): TileCoord[] {
    const z = Math.min(maxTileZoom, Math.max(0, Math.floor(this.zoom)));
    const scale = 2 ** z;
    const wp = this.worldPixels();
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const halfW = (this.widthPx * 0.5) / wp;
    const halfH = (this.heightPx * 0.5) / wp;

    const minX = Math.max(0, Math.floor((cx - halfW) * scale));
    const maxX = Math.min(scale - 1, Math.floor((cx + halfW) * scale));
    const minY = Math.max(0, Math.floor((cy - halfH) * scale));
    const maxY = Math.min(scale - 1, Math.floor((cy + halfH) * scale));

    const out: TileCoord[] = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        out.push({ z, x, y });
      }
    }
    return out;
  }

  computeTileMatrix(coord: TileCoord, extent: number = 4096): Float32Array {
    // Float64 camera-relative math avoids float32 jitter even at z20 street scale.
    const wp = this.worldPixels();
    const tileScale = 2 ** coord.z;
    const tileScreenPx = wp / tileScale;

    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);
    const tileOriginScreenX = (coord.x / tileScale - cx) * wp + this.widthPx * 0.5;
    const tileOriginScreenY = (coord.y / tileScale - cy) * wp + this.heightPx * 0.5;

    const sx = (tileScreenPx / extent) * (2 / this.widthPx);
    const sy = -(tileScreenPx / extent) * (2 / this.heightPx);
    const tx = (tileOriginScreenX / this.widthPx) * 2 - 1;
    const ty = 1 - (tileOriginScreenY / this.heightPx) * 2;

    return new Float32Array([
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, 0, 1, 0,
      tx, ty, 0, 1,
    ]);
  }

  computeTileScissorRect(
    coord: TileCoord,
    fbWidth: number,
    fbHeight: number,
  ): [number, number, number, number] {
    const wp = this.worldPixels();
    const tileScale = 2 ** coord.z;
    const [cx, cy] = lonLatToMercatorNormalized(this.centerLon, this.centerLat);

    const edgeFbX = (gridX: number): number => {
      const screenX = (gridX / tileScale - cx) * wp + this.widthPx * 0.5;
      return Math.round((screenX / this.widthPx) * fbWidth);
    };
    const edgeFbY = (gridY: number): number => {
      const screenY = (gridY / tileScale - cy) * wp + this.heightPx * 0.5;
      return Math.round((1 - screenY / this.heightPx) * fbHeight);
    };

    const x0 = Math.max(0, Math.min(fbWidth, edgeFbX(coord.x)));
    const x1 = Math.max(0, Math.min(fbWidth, edgeFbX(coord.x + 1)));
    const y0 = Math.max(0, Math.min(fbHeight, edgeFbY(coord.y + 1)));
    const y1 = Math.max(0, Math.min(fbHeight, edgeFbY(coord.y)));

    return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
  }
}
