// Territory, settlement, volcano, and natural-landmark navigation actions for WorldStudioStore.
import { clampLat } from '@fantasy-maps/core';
import { formatTierLabel, type MapA11yFeature, STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import type { WorldStudioStore } from './world-studio-store.js';

/** Opens the inspector directly on a realm, province, or municipality without leaving macro/regional context. */
export function worldStudioStoreInspectTerritory(
  self: WorldStudioStore,
  kind: 'realm' | 'province' | 'municipality',
  id: number,
): void {
  const summary = self.summary;
  if (!summary) return;
  const key = kind === 'realm' ? `polity:${id}` : `${kind}:${id}`;
  const geo = summary.territoryGeography?.[key];
  const polityGeo = kind === 'realm' ? summary.polityGeo?.[id] : undefined;
  let lon =
    geo?.anchorLon ??
    polityGeo?.anchorLon ??
    (summary.meta.bounds.minLon + summary.meta.bounds.maxLon) * 0.5;
  let lat =
    geo?.anchorLat ??
    polityGeo?.anchorLat ??
    (summary.meta.bounds.minLat + summary.meta.bounds.maxLat) * 0.5;
  const bounds = geo?.bounds ?? polityGeo?.bounds ?? summary.meta.bounds;

  if (!geo && !polityGeo) {
    const seatId =
      kind === 'realm'
        ? summary.polities.find((p) => p.id === id)?.capitalSettlementId
        : kind === 'province'
          ? summary.provinces.find((p) => p.id === id)?.seatSettlementId
          : summary.municipalities.find((m) => m.id === id)?.seatSettlementId;
    const seat = seatId !== undefined ? summary.settlements.find((s) => s.id === seatId) : undefined;
    if (seat) {
      lon = seat.lon;
      lat = seat.lat;
    }
  }

  if (self.renderer) {
    const cam = self.renderer.camera;
    const [sx, sy] = cam.lonLatToScreen(lon, lat);
    const offScreen =
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      sx < 40 ||
      sx > cam.widthPx - 40 ||
      sy < 40 ||
      sy > cam.heightPx - 40;
    const tooDeep =
      (kind === 'realm' && self.zoom >= 9) ||
      (kind === 'province' && self.zoom >= 11) ||
      (kind === 'municipality' && self.zoom >= STREET_A11Y_MIN_ZOOM);
    if (offScreen || tooDeep) {
      cam.fitBoundsInInsets(bounds, self.computeVisibleInsets());
      self.syncCameraFromRenderer();
      if (self.zoom < STREET_A11Y_MIN_ZOOM) {
        self.activeStreetSettlementId = null;
        self.pendingEnterSettlementId = null;
        self.pendingFocusFeatureId = null;
      }
      self.saveCamera();
      self.requestRender();
    }
  }

  self.inspectRequest = null;
  self.inspected = { lon, lat, hit: null, feature: null, territory: { kind, id } };
}

/** Centers/zooms onto a settlement at regional/city scale and opens the Settlement inspector on it. */
export function worldStudioStoreGoToSettlement(self: WorldStudioStore, settlementId: number): void {
  const summary = self.summary;
  if (!summary) return;
  const s = summary.settlements.find((st) => st.id === settlementId);
  if (!s) return;

  const polity = s.polityId !== null ? summary.polities.find((p) => p.id === s.polityId) : undefined;
  const tierLabel = formatTierLabel(s.administrativeTier);
  const realmName = polity?.name ?? null;
  const cityFeature: MapA11yFeature = {
    kind: 'city',
    id: `city-${s.id}`,
    settlementId: s.id,
    polityId: polity?.id ?? null,
    name: s.name,
    realmName,
    tierLabel,
    population: s.population,
    lon: s.lon,
    lat: s.lat,
    subtitle: realmName ? `${tierLabel} · ${realmName}` : `${tierLabel} · Unclaimed`,
    description: `${tierLabel}, population ${s.population.toLocaleString('en-US')}.`,
  };

  if (self.renderer) {
    const cam = self.renderer.camera;
    const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
    const offScreen =
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      sx < 40 ||
      sx > cam.widthPx - 40 ||
      sy < 40 ||
      sy > cam.heightPx - 40;
    const targetZoom =
      self.zoom >= STREET_A11Y_MIN_ZOOM
        ? 12.5
        : Math.max(self.zoom, s.administrativeTier === 'capital' ? 6 : 8);
    if (offScreen || Math.abs(targetZoom - self.zoom) >= 0.25) {
      cam.centerAtInInsets(s.lon, clampLat(s.lat), self.computeVisibleInsets(), targetZoom);
      self.syncCameraFromRenderer();
      if (self.zoom < STREET_A11Y_MIN_ZOOM) {
        self.activeStreetSettlementId = null;
        self.pendingEnterSettlementId = null;
        self.pendingFocusFeatureId = null;
      }
      self.saveCamera();
      self.requestRender();
    }
  }

  self.inspectPlace(s.lon, s.lat, cityFeature);
}

function centerAtRegionalPoint(
  self: WorldStudioStore,
  lon: number,
  lat: number,
  minZoom: number = 6.5,
): void {
  if (!self.renderer) return;
  const cam = self.renderer.camera;
  const [sx, sy] = cam.lonLatToScreen(lon, lat);
  const offScreen =
    !Number.isFinite(sx) ||
    !Number.isFinite(sy) ||
    sx < 40 ||
    sx > cam.widthPx - 40 ||
    sy < 40 ||
    sy > cam.heightPx - 40;
  const targetZoom = self.zoom >= STREET_A11Y_MIN_ZOOM ? 10.5 : Math.max(self.zoom, minZoom);
  if (offScreen || Math.abs(targetZoom - self.zoom) >= 0.25) {
    cam.centerAtInInsets(lon, clampLat(lat), self.computeVisibleInsets(), targetZoom);
    self.syncCameraFromRenderer();
    if (self.zoom < STREET_A11Y_MIN_ZOOM) {
      self.activeStreetSettlementId = null;
      self.pendingEnterSettlementId = null;
      self.pendingFocusFeatureId = null;
    }
    self.saveCamera();
    self.requestRender();
  }
}

/** Centers/zooms onto a volcano at regional scale and opens the Volcano inspector on it. */
export function worldStudioStoreGoToVolcano(self: WorldStudioStore, volcanoId: number): void {
  const v = self.summary?.volcanoes.find((volc) => volc.id === volcanoId);
  if (!v) return;
  centerAtRegionalPoint(self, v.lon, v.lat);
  self.inspectPlace(v.lon, v.lat, null, { forcedVolcanoId: v.id });
}

/** Centers/zooms onto a named lake, peak, or forest and opens its inspector card. */
export function worldStudioStoreGoToNaturalLandmark(
  self: WorldStudioStore,
  landmarkId: string,
): void {
  const nl = self.summary?.naturalLandmarks?.find((item) => item.id === landmarkId);
  if (!nl) return;
  if (nl.bounds && self.renderer) {
    const cam = self.renderer.camera;
    const insets = self.computeVisibleInsets();
    cam.fitBoundsInInsets(nl.bounds, insets);
    if (cam.zoom < 4.5 || cam.zoom > 8.0) {
      const clampedZoom = Math.min(8.0, Math.max(4.5, cam.zoom));
      cam.centerAtInInsets(nl.lon, clampLat(nl.lat), insets, clampedZoom);
    }
    self.syncCameraFromRenderer();
    if (self.zoom < STREET_A11Y_MIN_ZOOM) {
      self.activeStreetSettlementId = null;
      self.pendingEnterSettlementId = null;
      self.pendingFocusFeatureId = null;
    }
    self.saveCamera();
    self.requestRender();
  } else {
    centerAtRegionalPoint(self, nl.lon, nl.lat);
  }
  self.inspectPlace(nl.lon, nl.lat, null, { forcedNaturalLandmarkId: nl.id });
}
