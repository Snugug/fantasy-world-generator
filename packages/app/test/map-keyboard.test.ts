// Using the map from the keyboard. What is expected comes from the owner's rulings on it, not from
// the code; if a test fails, fix the code or get the ruling changed first.
// - The map is entered a level at a time: the map, its countries, a country's towns, a town's
//   quarters and landmarks. Enter goes in a level, Escape comes back out one level, to the item
//   left from and the view the map had then (owner, 2026-11-25).
// - Opening a town puts it at street level; a quarter and a landmark are each shown closer still
//   (owner, 2026-11-25: "zooms straight to it").
// - With the inspector open, Escape closes it and nothing else (owner, 2026-11-25).
// - Every move of the map made from the keyboard is announced (WCAG 4.1.3, status messages).
// - Street level starts at zoom 15, a quarter at 16.5 and a landmark at 17.5: the zooms at which
//   the map first draws streets, quarter names and landmark names.
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-version' }));
import { mapKeyboardStudio } from './helpers/map-keyboard-studio.js';

afterEach(() => vi.unstubAllGlobals());

type Studio = ReturnType<typeof mapKeyboardStudio>;
const viewOf = (s: Studio) => ({ lon: s.camera.centerLon, lat: s.camera.centerLat, zoom: s.camera.zoom });

/**
 * Into Sunreach, then into its capital Solara, with focus on the first quarter. `onCountry` and
 * `onTown` are the views the map had with focus on each, before going in.
 */
function insideSolara() {
  const s = mapKeyboardStudio();
  const world = viewOf(s);
  s.press('Enter');
  const onCountry = viewOf(s);
  s.press('Enter');
  const onTown = viewOf(s);
  s.press('Enter');
  const entered = s.store.liveAnnouncement;
  s.focusFirstItemInside();
  return { s, world, onCountry, onTown, entered };
}

describe('going into the map a level at a time', () => {
  it('Enter on the map goes to the largest country', () => {
    const s = mapKeyboardStudio();
    s.press('Enter');
    expect(s.layer()).toBe('realms');
    expect(s.focusedId()).toBe('realm-2');
  });

  it('Enter on a country shows the whole country and goes to its capital', () => {
    const s = mapKeyboardStudio();
    const worldZoom = s.camera.zoom;
    s.press('Enter');
    s.press('Enter');
    expect(s.layer()).toBe('cities');
    expect(s.focusedId()).toBe('city-20');
    expect(s.camera.zoom).toBeGreaterThan(worldZoom);
    expect(s.store.liveAnnouncement).toContain('Solara');
  });

  it('Enter on a town puts it at street level and says what is inside', () => {
    const { s, entered } = insideSolara();
    expect(s.layer()).toBe('streets');
    expect(s.camera.zoom).toBeGreaterThanOrEqual(15);
    expect(s.focusedId()).toBe('ward-20-w1');
    expect(entered).toBe('Entered Solara: 2 wards, 1 landmarks.');
  });

  it('arrow keys on an item move among its neighbours and leave the map where it is', () => {
    const s = mapKeyboardStudio();
    s.press('Enter');
    s.press('ArrowRight');
    expect(s.focusedId()).toBe('realm-1');
    s.press('ArrowRight');
    expect(s.focusedId()).toBe('realm-2');
    expect(s.store.liveAnnouncement).not.toContain('Panned');
  });

  it('a letter jumps to the next item whose name starts with it', () => {
    const s = mapKeyboardStudio();
    s.press('Enter');
    s.press('n');
    expect(s.focusedId()).toBe('realm-1');
  });
});

describe('Escape comes back out one level at a time', () => {
  it('with the inspector open, Escape closes it and stays on the item', () => {
    const { s } = insideSolara();
    expect(s.store.inspectorShown).toBe(true);
    s.press('Escape');
    expect(s.store.inspectorShown).toBe(false);
    expect(s.focusedId()).toBe('ward-20-w1');
    expect(s.layer()).toBe('streets');
  });

  it('from inside a town, back to the town with the view the map had before going in', () => {
    const { s, onTown } = insideSolara();
    s.press('Escape');
    s.press('Escape');
    expect(s.layer()).toBe('cities');
    expect(s.focusedId()).toBe('city-20');
    expect(s.camera.zoom).toBeCloseTo(onTown.zoom, 6);
    expect(s.camera.centerLon).toBeCloseTo(onTown.lon, 6);
    expect(s.camera.centerLat).toBeCloseTo(onTown.lat, 6);
    expect(s.store.liveAnnouncement).toContain('Returned to');
  });

  it('from a town, back to its country with the view the map had before going in, then back to the map', () => {
    const { s, world, onCountry } = insideSolara();
    s.press('Escape');
    s.press('Escape');
    s.press('Escape');
    expect(s.layer()).toBe('realms');
    expect(s.focusedId()).toBe('realm-2');
    expect(s.camera.zoom).toBeCloseTo(world.zoom, 6);
    expect(s.camera.centerLon).toBeCloseTo(onCountry.lon, 6);
    expect(s.camera.centerLat).toBeCloseTo(onCountry.lat, 6);
    s.press('Escape');
    expect(s.layer()).toBe('map');
    expect(s.onMap()).toBe(true);
    expect(s.store.focusedFeature).toBeNull();
    expect(s.store.liveAnnouncement).toBe('Returned to map canvas.');
  });
});

describe('moving the map from the keyboard', () => {
  it.each([
    ['ArrowRight', 'east', (lon: number, lat: number) => lon > 0 && Math.abs(lat) < 1e-9],
    ['ArrowLeft', 'west', (lon: number, lat: number) => lon < 0 && Math.abs(lat) < 1e-9],
    ['ArrowUp', 'north', (lon: number, lat: number) => lat > 0 && Math.abs(lon) < 1e-9],
    ['ArrowDown', 'south', (lon: number, lat: number) => lat < 0 && Math.abs(lon) < 1e-9],
  ] as const)('%s on the map moves the view %s and says so', (key, direction, moved) => {
    const s = mapKeyboardStudio();
    const before = { lon: s.camera.centerLon, lat: s.camera.centerLat };
    s.press(key);
    expect(moved(s.camera.centerLon - before.lon, s.camera.centerLat - before.lat)).toBe(true);
    expect(s.store.liveAnnouncement).toContain(`Panned map ${direction}`);
  });

  it('with Shift an arrow key moves the view further', () => {
    const plain = mapKeyboardStudio();
    plain.press('ArrowRight');
    const shifted = mapKeyboardStudio();
    shifted.press('ArrowRight', true);
    expect(shifted.camera.centerLon).toBeGreaterThan(plain.camera.centerLon);
  });

  it('+ zooms in, - zooms back out, and each says the zoom', () => {
    const s = mapKeyboardStudio();
    const { zoom } = viewOf(s);
    s.press('+');
    expect(s.camera.zoom).toBeGreaterThan(zoom);
    expect(s.store.liveAnnouncement).toBe(`Zoom level ${s.camera.zoom.toFixed(1)}.`);
    s.press('-');
    expect(s.camera.zoom).toBeCloseTo(zoom, 6);
  });

  it('0 shows the whole world again from anywhere, with focus back on the map', () => {
    const { s, world } = insideSolara();
    s.press('0');
    expect(s.camera.zoom).toBeCloseTo(world.zoom, 6);
    expect(s.camera.centerLon).toBeCloseTo(world.lon, 6);
    expect(s.onMap()).toBe(true);
    expect(s.layer()).toBe('map');
    expect(s.store.liveAnnouncement).toBe('Reset map view to full world.');
  });

  it('/ opens the place finder', () => {
    const s = mapKeyboardStudio();
    s.press('/');
    expect(s.view.openFinder).toHaveBeenCalledOnce();
  });
});

describe('how close the map goes to what is opened', () => {
  const zoomAfterOpening = (id: string): number => {
    const { s } = insideSolara();
    s.store.activateMapFeature(s.view.featureById.get(id)!);
    return s.camera.zoom;
  };

  it('a quarter is shown at zoom 16.5 and a landmark at 17.5', () => {
    expect(zoomAfterOpening('ward-20-w2')).toBe(16.5);
    expect(zoomAfterOpening('landmark-20-i1')).toBe(17.5);
  });

  it('opening a quarter from closer in does not zoom back out', () => {
    const { s } = insideSolara();
    s.store.activateMapFeature(s.view.featureById.get('landmark-20-i1')!);
    s.store.activateMapFeature(s.view.featureById.get('ward-20-w2')!);
    expect(s.camera.zoom).toBe(17.5);
  });

  it('what is opened is put at the middle of the map not covered by the panels', () => {
    const { s } = insideSolara();
    const ward = s.view.featureById.get('ward-20-w2')!;
    s.store.activateMapFeature(ward);
    const [x, y] = s.camera.lonLatToScreen(ward.lon, ward.lat);
    const insets = s.store.computeVisibleInsets();
    expect(x).toBeCloseTo(insets.left + (1440 - insets.left - insets.right) / 2, 3);
    expect(y).toBeCloseTo(insets.top + (900 - insets.top - insets.bottom) / 2, 3);
  });
});
