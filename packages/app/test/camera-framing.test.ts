// Where the map looks after the world changes. What is expected comes from the owner's rulings,
// not from the code; if a test fails, fix the code or get the ruling changed first.
// - A change of climate or of map width is the same map: the view stays on the same part of it,
//   showing the same share of it (owner: scale and climate changes are non-destructive).
// - A world shown afresh (a new one, or one turned on its side) is shown whole, in the part of the
//   screen the panels leave free.
import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, type GeoBounds } from '@fantasy-maps/core';
import { ViewportCamera } from '../src/lib/renderer/camera.js';
import { worldStudioStoreRemapCameraAcrossBounds } from '../src/lib/worldStore/world-studio-store-activate-map-feature.js';
import type { WorldStudioStore } from '../src/lib/worldStore/world-studio-store.js';

const TEMPERATE_NORTH: GeoBounds = { minLon: -30, minLat: 30, maxLon: 30, maxLat: 60 };
const TEMPERATE_SOUTH: GeoBounds = { minLon: -30, minLat: -60, maxLon: 30, maxLat: -30 };
const HALF_AS_WIDE: GeoBounds = { minLon: -15, minLat: 37.5, maxLon: 15, maxLat: 52.5 };

const cameraAt = (lon: number, lat: number, zoom: number) =>
  new ViewportCamera({ centerLon: lon, centerLat: lat, zoom, widthPx: 1440, heightPx: 900 });

/** How far across (0 to 1) and down (0 to 1) `bounds` the camera is centred, on the map as drawn. */
function placeWithin(camera: ViewportCamera, bounds: GeoBounds): [number, number] {
  const [x0, y1] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
  const [x1, y0] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
  const [x, y] = lonLatToMercatorNormalized(camera.centerLon, camera.centerLat);
  return [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)];
}

function moveWorld(camera: ViewportCamera, from: GeoBounds, to: GeoBounds): void {
  worldStudioStoreRemapCameraAcrossBounds({ renderer: { camera } } as unknown as WorldStudioStore, from, to);
}

describe('the view after a climate or width change', () => {
  it('a world moved to the southern hemisphere is still looked at in the same place, now south of the equator', () => {
    const camera = cameraAt(12, 51, 6);
    const [across, down] = placeWithin(camera, TEMPERATE_NORTH);
    moveWorld(camera, TEMPERATE_NORTH, TEMPERATE_SOUTH);
    const [acrossAfter, downAfter] = placeWithin(camera, TEMPERATE_SOUTH);
    expect(acrossAfter).toBeCloseTo(across, 9);
    expect(downAfter).toBeCloseTo(down, 9);
    expect(camera.centerLat).toBeLessThan(-30);
    expect(camera.centerLat).toBeGreaterThan(-60);
  });

  it('a world moved without changing size is shown at the same zoom', () => {
    const camera = cameraAt(12, 51, 6);
    moveWorld(camera, TEMPERATE_NORTH, TEMPERATE_SOUTH);
    expect(camera.zoom).toBeCloseTo(6, 9);
  });

  it('a world made half as wide is shown one zoom level closer, so the same share of it is on screen', () => {
    const camera = cameraAt(12, 51, 6);
    const [across] = placeWithin(camera, TEMPERATE_NORTH);
    moveWorld(camera, TEMPERATE_NORTH, HALF_AS_WIDE);
    expect(camera.zoom).toBeCloseTo(7, 9);
    expect(placeWithin(camera, HALF_AS_WIDE)[0]).toBeCloseTo(across, 9);
  });
});

describe('a world shown afresh', () => {
  const FREE = { top: 24, right: 28, bottom: 56, left: 380 };
  const LANDSCAPE: GeoBounds = { minLon: -30, minLat: 30, maxLon: 30, maxLat: 60 };
  const ON_ITS_SIDE: GeoBounds = { minLon: -15, minLat: 15, maxLon: 15, maxLat: 70 };

  it.each([
    ['a landscape world', LANDSCAPE],
    ['the world turned on its side', ON_ITS_SIDE],
  ])('%s is whole inside the free part of the screen, and as large as fits there', (_name, bounds) => {
    const camera = cameraAt(0, 0, 3);
    camera.fitBoundsInInsets(bounds, FREE);
    const [left, bottom] = camera.lonLatToScreen(bounds.minLon, bounds.minLat);
    const [right, top] = camera.lonLatToScreen(bounds.maxLon, bounds.maxLat);
    const free = { left: FREE.left, top: FREE.top, right: 1440 - FREE.right, bottom: 900 - FREE.bottom };
    expect(left).toBeGreaterThanOrEqual(free.left - 1e-6);
    expect(top).toBeGreaterThanOrEqual(free.top - 1e-6);
    expect(right).toBeLessThanOrEqual(free.right + 1e-6);
    expect(bottom).toBeLessThanOrEqual(free.bottom + 1e-6);
    const slack = Math.min(left - free.left, free.bottom - bottom);
    expect(slack).toBeCloseTo(0, 4);
    // Centred in the free part: the same gap on both sides of each axis.
    expect(left - free.left).toBeCloseTo(free.right - right, 4);
    expect(top - free.top).toBeCloseTo(free.bottom - bottom, 4);
  });
});
