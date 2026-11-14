declare module 'rbush' {
  export interface BBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }

  export default class RBush<T extends BBox = BBox> {
    constructor(maxEntries?: number);
    all(): T[];
    search(bbox: BBox): T[];
    collides(bbox: BBox): boolean;
    load(data: readonly T[]): this;
    insert(item: T): this;
    clear(): this;
    remove(item: T, equalsFn?: (a: T, b: T) => boolean): this;
  }
}

declare module 'geojson-vt' {
  export interface GeoJsonVtOptions {
    maxZoom?: number;
    indexMaxZoom?: number;
    indexMaxPoints?: number;
    tolerance?: number;
    extent?: number;
    buffer?: number;
    lineMetrics?: boolean;
    promoteId?: string | null;
    generateId?: boolean;
    debug?: 0 | 1 | 2;
  }

  export interface VtFeature {
    id?: number | string;
    type: 1 | 2 | 3;
    tags: Record<string, unknown> | null;
    geometry: Array<Array<[number, number]> | [number, number]>;
  }

  export interface VtTile {
    features: VtFeature[];
    numPoints: number;
    numSimplified: number;
    numFeatures: number;
    x: number;
    y: number;
    z: number;
    transformed: boolean;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }

  export interface GeoJsonVtIndex {
    tileCoords: Array<{ z: number; x: number; y: number }>;
    getTile(z: number, x: number, y: number): VtTile | null;
  }

  export default function geojsonvt(
    data: GeoJSON.GeoJSON,
    options?: GeoJsonVtOptions,
  ): GeoJsonVtIndex;
}
