// `LINE_VERTEX_GLSL`.
import { STATION_TRACKS_SHOWN_GLSL } from '../city-shaders.js';
import { OPEN_TRACK_CENTRE_M, OPEN_TRACK_HALF_M, SERVICE_BAND_M, SERVICE_BAND_MIN_PX } from './polygon-default-fragment-glsl.js';

export const LINE_VERTEX_GLSL = `#version 300 es
#define SERVICE_BAND_M ${SERVICE_BAND_M.toFixed(2)}
#define SERVICE_BAND_MIN_PX ${SERVICE_BAND_MIN_PX.toFixed(2)}
#define OPEN_TRACK_CENTRE_M ${OPEN_TRACK_CENTRE_M.toFixed(2)}
#define OPEN_TRACK_HALF_M ${OPEN_TRACK_HALF_M.toFixed(2)}
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_lineWidthPx;
uniform float u_taperByScalarA;
uniform float u_routeMode;
uniform float u_borderMode;
uniform float u_pxPerMeter;
out vec2 v_uv;
out vec2 v_lineMetrics;
out vec4 v_meta;
out vec2 v_tunnel;
out vec2 v_aaBand;
${STATION_TRACKS_SHOWN_GLSL}
void main() {
  v_uv = a_uv;
  float desiredWidthPx = max(u_lineWidthPx, 0.25);
  float visibility = 1.0;
  float cat = a_meta.y;

  bool isBorder = u_borderMode > 0.5;
  bool isRail = (u_routeMode > 1.5 && u_routeMode < 2.5) || (u_routeMode > 0.5 && cat > 4.5 && cat < 5.5);
  bool isAirship = (u_routeMode > 2.5 && u_routeMode < 3.5) || (u_routeMode > 0.5 && cat > 5.5 && cat < 6.5);
  bool isTeleport = (u_routeMode > 3.5 && u_routeMode < 4.5) || (u_routeMode > 0.5 && u_routeMode < 4.5 && cat > 6.5);
  // Train services (route mode 5): scalarA = service index (its colour), scalarB = its code (tiles
  // service-stripes.ts): an open-line copy (through x 4e6 + copy x 1e6 + band x 1e4 + lanes x 100 +
  // 2 x slot + 50), a point along a station track (-(1e4 + 10 n x 1000 + 10 k)), or a bare slot
  bool isService = u_routeMode > 4.5 && u_routeMode < 5.5;
  bool isWaterfall = u_routeMode > 5.5;
  float svcCode = a_meta.w;
  bool svcOnStation = isService && svcCode < -9999.5;
  bool svcOpen = isService && svcCode > 999999.5;
  float svcThrough = svcOpen && svcCode > 3999999.5 ? 1.0 : 0.0;
  float svcCopy = svcOpen && (svcCode - svcThrough * 4000000.0) > 1999999.5 ? 2.0 : 1.0;
  float svcK = 0.0;
  float svcN = 1.0;
  float svcSlot = svcCode;
  // A point on a goods branch or depot (tiles service-stripes.ts SERVICE_STATION_SHOWN_CODE) is drawn
  // at every city zoom, not faded in with the station's own tracks.
  bool svcShown = svcOnStation && svcCode < -2009999.5;
  if (svcOnStation) {
    float c = -svcCode - 10000.0 - (svcShown ? 2000000.0 : 0.0);
    float nq = floor((c + 0.5) / 1000.0);
    svcN = nq / 10.0;
    svcK = (c - nq * 1000.0) / 10.0;
    svcSlot = 0.0;
  } else if (svcOpen) {
    float c = svcCode - svcThrough * 4000000.0 - svcCopy * 1000000.0;
    svcK = floor((c + 0.5) / 10000.0);
    float r2 = c - svcK * 10000.0;
    svcN = floor((r2 + 0.5) / 100.0);
    svcSlot = (r2 - 100.0 * svcN - 50.0) * 0.5;
  }
  float svcFloorPx = min(SERVICE_BAND_MIN_PX, max(2.2, 6.6 / max(svcN, 1.0)));
  float svcBandW = max(SERVICE_BAND_M / max(svcN, 1.0) * u_pxPerMeter, svcFloorPx);

  if (isWaterfall) {
    // In-water waterfall whitewater matches the exact physical river width curve (1.4 px floor, zero
    // narrow-stream inflation!), clipped cleanly inside river water via GPU stencil bit 1 (0x03).
    float widthMeters = max(a_meta.z, 4.0);
    float baseWfPx = 1.15 * clamp(0.28 + 0.085 * pow(widthMeters, 0.56), 0.35, 5.2);
    float wfZoom = pow(1.36, clamp(u_zoom - 4.5, -1.5, 3.8));
    desiredWidthPx = max(baseWfPx * wfZoom, 1.4);
    if (u_pxPerMeter > 0.0) {
      float physWfPx = clamp(widthMeters * u_pxPerMeter, 1.4, 920.0);
      desiredWidthPx = mix(desiredWidthPx, physWfPx, smoothstep(7.2, 9.8, u_zoom));
    }
    visibility = smoothstep(4.8, 5.8, u_zoom);
  } else if (u_taperByScalarA > 0.5) {
    // Physical-meter river tapering: a_meta.z = channel width in meters, a_meta.w = mouthBlend (0..1).
    // Smooth macro cartographic hierarchy transitions seamlessly to 1:1 physical meters across z7.2..z9.8.
    float widthMeters = max(a_meta.z, 3.0);
    float baseRiverPx = u_lineWidthPx * clamp(0.28 + 0.085 * pow(widthMeters, 0.56), 0.35, 5.2);
    float riverZoom = pow(1.36, clamp(u_zoom - 4.5, -1.5, 3.8));
    desiredWidthPx = baseRiverPx * riverZoom;
    if (u_pxPerMeter > 0.0) {
      float physRiverPx = clamp(widthMeters * u_pxPerMeter, 1.4, 960.0);
      desiredWidthPx = mix(desiredWidthPx, physRiverPx, smoothstep(7.2, 9.8, u_zoom));
      // Polygon-backed reaches (cat 2 = ocean, cat 4 = fresh lake, cat 6 = salt lake) fade smoothly to zero
      // once the river-water polygon layer resolves past ~2 px wide, avoiding dark centerline seams.
      bool isPolyBacked = (cat > 1.5 && cat < 2.5) || (cat > 3.5 && cat < 4.5) || cat > 5.5;
      if (isPolyBacked) {
        visibility *= 1.0 - smoothstep(1.8, 3.4, physRiverPx);
      }
    }
  } else if (isBorder) {
    if (u_borderMode > 2.5) {
      // Municipal sub-border (dash–double-dot): fades in smoothly from regional zoom
      desiredWidthPx = max(u_lineWidthPx, 2.5) * pow(1.13, clamp(u_zoom - 5.5, -0.6, 4.0));
      visibility = smoothstep(4.2, 5.2, u_zoom);
    } else if (u_borderMode > 1.5) {
      // Provincial sub-border (dash–dot): lighter than national border
      desiredWidthPx = max(u_lineWidthPx, 3.0) * pow(1.15, clamp(u_zoom - 4.5, -0.8, 4.5));
    } else {
      float frontierScale = a_meta.z > 1.5 ? 1.0 : 0.85;
      desiredWidthPx = max(u_lineWidthPx, 3.0) * frontierScale * pow(1.18, clamp(u_zoom - 4.5, -0.8, 5.0));
    }
  } else if (isService) {
    // Continuous width across all zooms: slightly bolder at macro overview (<= z6.5) for distance
    // legibility, smoothly settling into svcFloorPx well before z11, then growing 1:1 with physical track width.
    float macroScale = mix(1.25, 1.0, smoothstep(5.5, 8.5, u_zoom));
    float physBandW = SERVICE_BAND_M / max(svcN, 1.0) * u_pxPerMeter;
    desiredWidthPx = svcOnStation ? svcBandW : max(physBandW, svcFloorPx * macroScale);
    // From the zoom a station's own tracks are shown (stationTracksShown, tiles
    // stationTracksApartZoom), station services replace open-line through pieces seamlessly at the
    // exact same width and slot order. Copy 2 (opposite running track) emerges only as the two
    // physical running tracks actually separate on screen (~z15..z16) so it never mirror-flips
    // or overwrites Copy 1 at mid-zooms.
    float stripe = u_pxPerMeter > 0.0 ? stationTracksShown(u_pxPerMeter) : 0.0;
    float trackSplit = u_pxPerMeter > 0.0 ? smoothstep(0.55, 1.15, u_pxPerMeter) : 0.0;
    if (svcOnStation) visibility = svcShown ? 1.0 : stripe;
    if (svcThrough > 0.5) visibility *= 1.0 - stripe;
    if (svcCopy > 1.5) visibility *= stripe * trackSplit;
  } else if (isRail) {
    bool isPassingLoop = a_meta.w > -2.5 && a_meta.w < -1.5;
    bool isSingleTrack = a_meta.w < -2.5 || a_meta.w > 5.5;
    bool isStationThrough = a_meta.w > -1.5 && a_meta.w < -0.5;
    if (isPassingLoop) {
      // Open-line passing loop or intermediate refuge siding: single 2.7 m track shown from track-detail zoom.
      float physSinglePx = u_pxPerMeter > 0.0 ? max(2.0 * OPEN_TRACK_HALF_M * u_pxPerMeter, 1.4) : 1.4;
      desiredWidthPx = physSinglePx;
      visibility = u_pxPerMeter > 0.0 ? stationTracksShown(u_pxPerMeter) : 0.0;
    } else {
      // Bold at macro overview (<= z6.5) for distance legibility, smoothly converging into true 1:1 street scale
      // (single 2.7 m track for single-track lines, 6.1 m twin tracks for double-track lines).
      float railLowBoost = mix(1.25, 1.0, smoothstep(5.5, 8.2, u_zoom));
      desiredWidthPx = max(u_lineWidthPx * (isSingleTrack ? 0.80 : 0.92), isSingleTrack ? 2.8 : 3.3) * railLowBoost;
      if (u_pxPerMeter > 0.0) {
        float railFloorPx = isSingleTrack
          ? mix(2.9, 3.0, smoothstep(8.0, 14.5, u_zoom))
          : mix(3.75, 4.0, smoothstep(8.0, 14.5, u_zoom));
        float physTrackM = isSingleTrack ? (2.0 * OPEN_TRACK_HALF_M) : (2.0 * (OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M));
        float physRailPx = max(physTrackM * u_pxPerMeter, railFloorPx);
        desiredWidthPx = mix(desiredWidthPx, physRailPx, smoothstep(7.5, 9.5, u_zoom));
      }
      // Tunnel pieces (1..4) get a wider quad for portal ticks; rail bridges (5 double / 6 single) widen for deck & parapets.
      if (a_meta.w > 0.5 && a_meta.w < 4.5) desiredWidthPx *= 1.8;
      else if (a_meta.w > 4.5) desiredWidthPx *= 1.38;
      // The running line between a station's throat ends gives way cleanly to the station's own tracks
      if (isStationThrough) visibility = 1.0 - stationTracksShown(u_pxPerMeter);
    }
  } else if (isAirship) {
    desiredWidthPx = max(u_lineWidthPx, 3.8) * pow(1.25, clamp(u_zoom - 4.5, -1.0, 5.5));
  } else if (isTeleport) {
    if (cat > 7.5) {
      desiredWidthPx = max(u_lineWidthPx, 3.4) * pow(1.26, clamp(u_zoom - 4.5, -0.8, 5.5));
    } else {
      desiredWidthPx = max(u_lineWidthPx * 0.72, 2.8) * pow(1.22, clamp(u_zoom - 4.5, -0.7, 5.5));
    }
  } else if (u_routeMode > 0.5) {
    // Route category widths: 4 = sea lane, 3 = paved highway, 2 = unpaved road, 1 = trail
    // Land roads get a gentle low-zoom readability boost at <= z6.5 before seamlessly joining city street curves.
    float catWidth = cat > 3.5 ? 0.95 : (cat > 2.5 ? 2.45 : (cat > 1.5 ? 1.12 : 0.70));
    float routeZoom = cat > 3.5
      ? pow(1.14, clamp(u_zoom - 4.8, -1.1, 4.5))
      : mix(1.28, 1.0, smoothstep(5.5, 7.8, u_zoom));
    desiredWidthPx = catWidth * max(u_lineWidthPx, 0.5) * routeZoom;
    if (cat < 1.5) {
      visibility = smoothstep(4.1, 5.5, u_zoom);
    } else if (cat < 2.5) {
      visibility = smoothstep(2.6, 3.6, u_zoom);
    }
    if (cat < 3.5 && u_pxPerMeter > 0.0) {
      // Regional roads share the exact city street width curve from z7.2 upward so gate handoffs are seamless
      // and never shrink or cap out below city arterial scale.
      float roadMeters = cat > 2.5 ? 12.0 : (cat > 1.5 ? 7.5 : 4.0);
      float cityFloorPx = cat > 2.5
        ? mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom))
        : (cat > 1.5 ? mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)) : mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)));
      float cityRoadPx = max(roadMeters * u_pxPerMeter, cityFloorPx);
      desiredWidthPx = mix(desiredWidthPx, cityRoadPx, smoothstep(7.0, 8.2, u_zoom));
    }
    // World road river bridges (scalarB == 3) get parapet deck clearance matching city bridges.
    if (cat <= 3.5 && a_meta.w > 2.5 && a_meta.w < 3.5) {
      desiredWidthPx = max(desiredWidthPx * 1.18, 3.2);
    }
  }

  // Enforce >= 1.15 physical device pixels and pad plain/coastline/river ribbons with an analytical
  // +1.0/dpr px SDF anti-aliasing skirt so thin 1.25 px coastlines and 5-10 m streams never drop pixel centers!
  float dpr = max(u_pixelRatio, 1.0);
  float minRasterPx = 1.15 / dpr;
  float coreWidthPx = max(desiredWidthPx, minRasterPx);
  float subpixelAlpha = clamp(desiredWidthPx / max(coreWidthPx, 0.001), 0.0, 1.0) * visibility;
  bool useAaSkirt = !isBorder && !isService && !isRail && !isAirship && !isTeleport && !isWaterfall && u_routeMode < 0.5;
  float aaPadPx = useAaSkirt ? (1.0 / dpr) : 0.0;
  float geomWidthPx = coreWidthPx + 2.0 * aaPadPx;
  v_meta = vec4(a_meta.xyz, subpixelAlpha);
  v_aaBand = vec2(coreWidthPx * 0.5, aaPadPx);

  float pxPerTileUnit = (512.0 * exp2(u_zoom - u_tileCoord.x)) / 4096.0;
  v_lineMetrics = vec2(a_uv.x * pxPerTileUnit, geomWidthPx * 0.5);
  // Rail tunnels (tiles line-buffer): scalarB = tunnel code, scalarA = tile units left to the piece end
  v_tunnel = vec2(a_meta.w, a_meta.z * pxPerTileUnit);
  float tilePerPx = 1.0 / pxPerTileUnit;
  vec2 offsetPos = a_pos + a_extrude * (geomWidthPx * 0.5 * tilePerPx);
  if (isRail && !(a_meta.w > -2.5 && a_meta.w < -1.5) && (a_meta.w < 0.5 || a_meta.w > 4.5) && u_pxPerMeter > 0.0) {
    v_tunnel.y = stationTracksShown(u_pxPerMeter);
  }
  if (isService) {
    // Services sharing a stretch are drawn side by side without any sudden snap at z11:
    // - Below z10.5, overview lane spacing & order smoothly converge to exact band order (svcK)
    //   and shoulder-to-shoulder spacing (1.0) so crossing stationTracksShown has zero jump.
    // - Copy 1 glides smoothly from the corridor centre onto the left running track (-1.7 m) as
    //   trackSplit rises (~z15..z16), while Copy 2 emerges cleanly onto the right running track (+1.7 m).
    vec2 normal = a_extrude * a_uv.y;
    float trackSplit = u_pxPerMeter > 0.0 ? smoothstep(0.55, 1.15, u_pxPerMeter) : 0.0;
    float orderBlend = smoothstep(7.8, 10.2, u_zoom);
    float laneSpacing = mix(1.08, 1.0, smoothstep(7.5, 9.8, u_zoom));
    float bandFromLeft = ((svcN - 1.0) * 0.5 - svcK) * geomWidthPx;
    float offsetPx = 0.0;
    if (svcOnStation) {
      offsetPx = -bandFromLeft;
    } else if (svcOpen) {
      float side = svcCopy > 1.5 ? -1.0 : 1.0;
      float overviewOffsetPx = svcSlot * geomWidthPx * laneSpacing;
      float singleCorridorOffsetPx = -bandFromLeft;
      float splitTrackOffsetPx = -side * (OPEN_TRACK_CENTRE_M * u_pxPerMeter * trackSplit + bandFromLeft);
      offsetPx = svcCopy > 1.5
        ? splitTrackOffsetPx
        : mix(mix(overviewOffsetPx, singleCorridorOffsetPx, orderBlend), splitTrackOffsetPx, trackSplit);
    } else {
      offsetPx = svcSlot * geomWidthPx * laneSpacing;
    }
    offsetPos += normal * (offsetPx * tilePerPx);
    // Smoothly morph casing style from overview lanes to track-band styling with zero pop at z11.
    float styleBlend = smoothstep(9.0, 12.5, u_zoom);
    v_tunnel = vec2(styleBlend, 0.0);
  }
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;
