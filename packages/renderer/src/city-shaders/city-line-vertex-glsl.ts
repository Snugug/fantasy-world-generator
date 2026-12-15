// `CITY_LINE_VERTEX_GLSL`.
export const CITY_LINE_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_pxPerMeter;
out vec2 v_uv;
out vec2 v_lineMetrics;
out vec4 v_meta;
void main() {
  v_uv = a_uv;
  // Exact pixel scale per tile unit even when displaying a parent ancestor fallback tile
  float pxPerTileUnit = (512.0 * exp2(u_zoom - u_tileCoord.x)) / 4096.0;
  float physWidthPx = max(0.05, a_meta.z * pxPerTileUnit);
  int lineKind = int(floor(a_meta.w + 0.5));

  // Keep street hierarchy, bridges, rail spurs, and walls legible from z7.2..z15 while scaling 1:1 physically above.
  // Floor curves match regional paved/unpaved/trail roads in default-shaders.ts for seamless gate handoffs.
  float desiredWidthPx = physWidthPx;
  if (lineKind == 0 || lineKind == 6) {
    desiredWidthPx = max(physWidthPx, mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom)));
  } else if (lineKind == 1) {
    desiredWidthPx = max(physWidthPx, mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)));
  } else if (lineKind == 2) {
    desiredWidthPx = max(physWidthPx, mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)));
  } else if (lineKind == 3) {
    desiredWidthPx = max(physWidthPx, mix(3.1, 5.4, smoothstep(7.2, 13.5, u_zoom)));
  } else if (lineKind == 4) {
    desiredWidthPx = max(physWidthPx, mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)));
  } else if (lineKind == 7) {
    // One station track: true physical width, crisp 1.4 px floor matching freight & open-line tracks
    desiredWidthPx = max(physWidthPx, 1.4);
  } else if (lineKind == 25) {
    // A freight branch or depot track (tiles FREIGHT_TRACK_LINE_KIND)
    desiredWidthPx = max(physWidthPx, 1.4);
  } else if (lineKind == 24) {
    // Platform edge (coping): true physical width with subpixel AA
    desiredWidthPx = physWidthPx;
  } else if (lineKind >= 10 && lineKind <= 19) {
    desiredWidthPx = max(physWidthPx, mix(1.5, 3.8, smoothstep(7.8, 13.5, u_zoom)));
  } else if (lineKind >= 26 && lineKind <= 33) {
    // A street's crossing of a railway (tiles RAIL_BRIDGE_LINE_KIND, LEVEL_CROSSING_LINE_KIND): never
    // narrower than the street it carries is drawn (kinds 0, 1, 2, 4 above); a bridge (its deck,
    // parapets and shadow) wider by the parapets and shadow
    int t = (lineKind - 26) - 4 * ((lineKind - 26) / 4);
    float streetPx = t == 0 ? mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom)) : t == 1 ? mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)) : t == 2 ? mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)) : mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom));
    desiredWidthPx = max(physWidthPx, lineKind <= 29 ? streetPx * 1.25 + 3.0 : streetPx);
  } else if (lineKind == 34) {
    // The rails through a level crossing: physical width with crisp 1 px floor
    desiredWidthPx = max(physWidthPx, 1.0);
  } else if (lineKind == 35) {
    // A railway bridge's deck (tiles RAIL_BRIDGE_DECK_LINE_KIND): wider than the track it carries
    desiredWidthPx = max(physWidthPx, 3.6);
  } else if (lineKind >= 36 && lineKind <= 38) {
    // Field hedgerows, dry-stone field walls & timber fences: pure true physical width + smooth subpixel AA
    // so field boundaries scale continuously from z7..z20 with zero abrupt pop-in!
    desiredWidthPx = physWidthPx;
  } else if (lineKind == 39) {
    // Unpaved rural dirt track / cart lane through countryside sites (matches incoming trail/cart road)
    desiredWidthPx = max(physWidthPx, mix(0.65, 1.5, smoothstep(8.5, 15.0, u_zoom)));
  } else if (lineKind == 40) {
    // Dead-end railway buffer stop beam: pure physical scale, fading in smoothly at street zoom.
    desiredWidthPx = physWidthPx;
  } else if (lineKind == 41) {
    // Switch/crossing overlap rails (ballast + steel rails, no duplicate sleepers): exact track width.
    desiredWidthPx = max(physWidthPx, 1.4);
  } else if (lineKind == 42 || lineKind == 43) {
    // Unified switch timbers (42) and frog check rails (43): physical scale, fading in smoothly at street zoom.
    desiredWidthPx = physWidthPx;
  }

  float minRasterPx = 1.15 / max(u_pixelRatio, 1.0);
  float geomWidthPx = max(desiredWidthPx, minRasterPx);
  float subpixelAlpha = clamp(desiredWidthPx / max(geomWidthPx, 0.001), 0.0, 1.0);
  if ((lineKind == 42 || lineKind == 43) && u_pxPerMeter > 0.0) {
    subpixelAlpha *= smoothstep(1.9, 2.75, u_pxPerMeter);
  }

  v_meta = vec4(a_meta.x, a_meta.y, a_meta.w, subpixelAlpha);
  v_lineMetrics = vec2(a_uv.x * pxPerTileUnit, geomWidthPx * 0.5);

  float tilePerPx = 1.0 / max(pxPerTileUnit, 1e-6);
  vec2 offsetPos = a_pos + a_extrude * (geomWidthPx * 0.5 * tilePerPx);
  // Below ~z16, pixel-width service stripes can be slightly wider than the track's ground metres;
  // extend street railway bridge ends outward by a small pixel cushion that vanishes at true physical scale.
  if (lineKind >= 26 && lineKind <= 29 && u_pxPerMeter > 0.0) {
    float bridgeEndPadPx = mix(5.5, 0.0, smoothstep(0.45, 1.35, u_pxPerMeter));
    if (bridgeEndPadPx > 0.01) {
      vec2 normal = a_extrude * a_uv.y;
      vec2 tangent = vec2(normal.y, -normal.x);
      float endSign = a_uv.x < 0.001 ? -1.0 : 1.0;
      offsetPos += tangent * (endSign * bridgeEndPadPx * tilePerPx);
    }
  }
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;
