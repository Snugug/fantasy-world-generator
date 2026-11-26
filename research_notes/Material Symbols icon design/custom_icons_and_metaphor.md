# Custom icons in the Material Symbols style, and how the set depicts buildings and places

Research date: 2026-11-25. Source labels used below: **[P]** primary Google source, **[S]** secondary/third party, **[SVG]** measured or observed by me from the SVGs Google distributes (inference from inspection, not a published rule). The m3/m2 guideline pages carry no visible publication date; they were read as rendered on 2026-11-25.

SVG variant URL pattern used for all measurements (Google's static host; `{variant}` is e.g. `default`, `wght200grad200`, `fill1`):
`https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/{icon}/{variant}/{20|24|40|48}px.svg`

## What official resources exist for drawing custom Material icons, and what steps and rules do they give?

### Takeaway
Google publishes exactly one drawing template, an Adobe Illustrator 24dp keyline file (`gm_icon_template.ai`), plus written rules on m3.material.io "Designing icons" (grid, live area, keyline shapes, 2dp stroke, 2dp exterior corner radius, square interior corners, squared terminals, face-forward). I found no official Figma grid template; the only official Figma resource is the Material Symbols plugin, which inserts existing symbols.

### Cited Findings
- [P] M3 "Designing icons" says: if the library does not cover a need "you may want to create your own. Download this 24dp keyline template (ZIP file) to design custom icons in Adobe Illustrator"; template is Apache 2.0. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Template download URL: `https://storage.googleapis.com/material-io-design/downloads/gm_icon_template.ai.zip`. I downloaded it: it contains a single file, `gm_icon_template.ai` (235 KB), file-dated 2026-01-23, server Last-Modified 2026-01-27. The same URL is linked from the M2 page ("Create your own system and product icons with these Adobe Illustrator files including the 24dp icon grid"). I did not open the .ai file. — [template zip](https://storage.googleapis.com/material-io-design/downloads/gm_icon_template.ai.zip); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Sizes: standard icons are 24dp x 24dp, "create icons for viewing at 100% scale" for pixel accuracy. Additional optical sizes 20dp, 40dp, 48dp; 20dp is "primarily for desktop, dense layouts, and small scale visuals". — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Live area: content is limited to a 20dp x 20dp live area with 2dp padding all round. "If additional visual weight is needed, content may extend into the padding"; nothing may extend outside the 24dp trim area. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] M2 only: for the dense 20dp icon the live area is 16dp x 16dp with 2dp padding. (M3 page does not restate this.) — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Keyline shapes on the 24dp grid: square 18 x 18dp; circle 20dp diameter; vertical rectangle 20 high x 16 wide; horizontal rectangle 16 high x 20 wide. M2 adds that keylines also exist for "orthogonals, and diagonals". — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Pixel alignment: "Position icons 'on pixel' within the icon grid"; M2 phrases it as making X and Y coordinates integers without decimals. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Corners: "Corner radii are 2dp by default. For the outlined style symbols, interior corners are square, not rounded. For shapes 2dp wide or less, stroke corners shouldn't be rounded." Rounded style rounds interior and exterior; Sharp style reduces radii from 2dp to 0dp. Cautions: overly round corners reduce legibility; do not use inconsistent radii. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Stroke: "The recommended stroke weight for icons is 2dp or the regular weight (400), which includes curves, angles, and both interior and exterior strokes." Use consistent stroke weights and squared stroke terminals; do not use rounded terminals. An image caption notes arrowhead terminals trimmed to 45 degrees. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Optical corrections for complex shapes: allowed, but "should use the geometric forms on which all other icons are based, without skewing or distorting those shapes". Examples: paperclip uses 1.5dp of the 2dp stroke; ramen bowl mixes 1.5dp and 2dp strokes in one icon. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] M2 on stroke alignment when outlining: "In most cases, the stroke is best aligned with the inside of a shape"; occasionally centre or outside works better. M2 custom-theme corner guidance: recommended radius 0dp to 4dp; "If the stroke is 2dp or less, the corner radius must be 1dp." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Google's own designer workflow (Sehee Lee, interview dated May 11, 2022): image-search the term to get a "universal perspective" on the metaphor; pick a few representations; "establish a base shape using the 4 design metrics: keyline shapes, material grid, stroke weight and radii corners"; add essential lines; then "subtract the unnecessary details"; "Squinting my eyes definitely helps". Then name per convention, add search metadata, upload; "The pipeline auto generates SVGs, PNGs and icon fonts." — [Material Icons: Sehee Lee](https://m3.material.io/blog/material-icons-sehee-lee-interview)
- [P] Same interview: "Material Symbols are technically a new font and not a simple vector drawing ... created in a font development tool". — [Material Icons: Sehee Lee](https://m3.material.io/blog/material-icons-sehee-lee-interview)
- [P] Official Figma resource: a Material Symbols Figma plugin "to easily search and add Symbols directly to your design" (announced Apr 19, 2022). It is an inserter for existing symbols, not a drawing template. — [Introducing Material Symbols](https://m3.material.io/blog/introducing-symbols); [Figma plugin](https://www.figma.com/community/plugin/1088610476491668236)
- [P] Google does not accept contributed finished icon designs: requests go through GitHub issues, pull requests with finished SVGs are not accepted (per README, as summarised by the fetch tool). So custom icons stay local to a project. — [material-design-icons README](https://github.com/google/material-design-icons/blob/master/README.md)
- [P] Licence: Apache 2.0; remixing and re-sharing allowed. — [material-design-icons README](https://github.com/google/material-design-icons/blob/master/README.md)

### Inferences
- The published rules are all stated for the 24dp, weight-400 master. Google gives no written recipe for drawing a custom icon at another weight/grade/optical size; that has to be derived from the distributed SVG variants (next section).
- A Figma workflow has to be self-built: a 24 x 24 frame with a 1dp grid and the four keyline shapes (18 square, 20 circle, 16x20 and 20x16 rectangles) reproduces everything the .ai template is documented to contain.

### Gaps
- I did not open `gm_icon_template.ai`, so its exact layers (for example whether it includes 20dp grids or diagonal keylines) are unconfirmed.
- No official Figma community grid/keyline file was found. A search suggested community "Material Symbols as components" files exist, but I did not verify any specific file.
- No Google guidance on export settings (SVG optimisation, precision) for custom icons was found.

## What are the SVG conventions of Material Symbols files, and how would a custom SVG match the font at opsz 20, wght 200, GRAD 200, FILL 0?

### Takeaway
Every distributed Material Symbols SVG is a single filled `<path>` in `viewBox="0 -960 960 960"` (960 units per icon side, y negative upward from the bottom edge, no stroke attributes); strokes are pre-expanded outlines. Google ships a static SVG for the exact target combination (`wght200grad200/20px.svg`), where 48 units equal 1px and a typical stroke is 58 units (about 1.2px), so the practical method is to draw on the 20px optical master and expand a centred 58-unit stroke.

### Cited Findings
- [P] Axes: FILL 0..1; wght 100..700 (default 400), "Weight can also affect the overall size of the symbol"; GRAD -25/-50..200 (default 0), finer than weight with smaller effect on size; opsz 20..48dp, adjusts stroke weight automatically with size. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols); [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] README: grade range -50 to 200; "only the 20 and 24 px versions have perfect pixel-grid alignment"; the symbols were built as variable fonts first, based on the 24px Material Icons designs (as summarised by the fetch tool). — [material-design-icons README](https://github.com/google/material-design-icons/blob/master/README.md)
- [P] M3 usage rule relevant to weight 200: "Don't use the lightest weight for standard-size (24dp) icons. The minimum weight for this size should be 200." Positive grade is for emphasis, e.g. an active state. — [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] Repo layout: `symbols/` contains `android`, `ios`, `web`. Under `symbols/web/{icon}/materialsymbolsoutlined/` there are 168 SVGs per icon named `{icon}[_wght100|200|300|500|600|700][grad200|gradN25][fill1]_{20|24|40|48}px.svg` (e.g. `castle_wght200grad200_20px.svg`, `castle_wght200grad200fill1_20px.svg`; no token means wght 400 / GRAD 0 / FILL 0). So static SVGs exist only for grades -25, 0, 200 and the four optical sizes. Last commit touching `symbols/web/castle` is "Update Symbols 2024-05-04". — [GitHub contents API listing](https://api.github.com/repos/google/material-design-icons/contents/symbols/web/castle/materialsymbolsoutlined); [repo](https://github.com/google/material-design-icons/tree/master/symbols/web)
- [SVG] File shape, verbatim for castle at the target variant: `<svg xmlns="http://www.w3.org/2000/svg" height="20" viewBox="0 -960 960 960" width="20"><path d="..."/></svg>`. No `fill`, `stroke`, `fill-rule`, `<g>`, or transforms. `width`/`height` equal the optical size; the viewBox is 960 for every optical size. — [castle wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/wght200grad200/20px.svg)
- [SVG] Because there is no `fill-rule` attribute the default nonzero rule applies; counters (door, windows) are made by subpaths wound in the opposite direction. Paths use compact relative commands (`h`, `v`, `l`, `q`, `t`, `Z`); curves are quadratic (`q`/`t`), which is consistent with TrueType-outline origin. — [castle default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/default/24px.svg)
- [SVG] Outline paths end with a degenerate zero-area subpath such as `Zm-40 40Z` or `Zm320-350Z` (a lone point near the icon centre). The FILL 1 files omit it. It draws nothing. — [castle default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/default/24px.svg); [castle fill1 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/fill1/24px.svg)
- [SVG] Unit scale: 960 / 24 = 40 units per dp in the 24px file; 960 / 20 = 48 units per px in the 20px file. The 24px wght-400 files sit exactly on that grid: `crop_square` outer edge 120..840 (3dp..21dp, the 18dp square keyline), stroke 80 units (2dp), outer corner radius 80 (2dp), inner corners square. — [crop_square default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/default/24px.svg)
- [SVG] Measured stroke widths (units; px at the nominal size):

  | variant | castle | crop_square |
  |---|---|---|
  | wght400 GRAD0 opsz24 | 80 (2.00px) | 80 (2.00px) |
  | wght400 GRAD0 opsz20 | 72 (1.50px) | 84 (1.75px) |
  | wght400 GRAD0 opsz40 | not measured | 66.67 (2.78px) |
  | wght400 GRAD0 opsz48 | not measured | 60 (3.00px) |
  | wght200 GRAD0 opsz20 | 32 (0.67px) | 44 (0.92px) |
  | wght400 GRAD200 opsz20 | 98 (2.04px) | 110 (2.29px) |
  | **wght200 GRAD200 opsz20** | **58 (1.21px)** | **70 (1.46px)** |
  | wght200 GRAD200 opsz24 | not measured | 66 (1.65px) |
  | wght100 GRAD0 opsz24 | not measured | 28 (0.70px) |
  | wght700 GRAD0 opsz24 | not measured | 126 (3.15px) |
  | wght400 GRAD-25 opsz24 | not measured | 75 (1.88px) |

  `home` and `cottage` at wght200 GRAD200 opsz20 also measure 58 units. — [castle variants](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/wght200grad200/20px.svg); [crop_square variants](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/wght200grad200/20px.svg); [home](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/home/wght200grad200/20px.svg)
- [SVG] The stroke centreline does not move with weight or grade at a fixed optical size. Castle left wall at opsz20: wght400 = 48..120, wght200 = 68..100, wght200 GRAD200 = 55..113, wght400 GRAD200 = 35..133; centre is x=84 in all four. GRAD 200 adds 26 units to the stroke (13 per side) at both wght 200 and wght 400. — [castle wght200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/wght200/20px.svg); [castle grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/grad200/20px.svg)
- [SVG] The 20px file is a redrawn master on a 20px grid, not the 24px drawing scaled: castle spans x 40..920 (1dp..23dp) at opsz24 and 48..912 (1px..19px) at opsz20, with all wght-400 coordinates multiples of 24 units (half pixels). — [castle default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/default/20px.svg)
- [SVG] Corners at the target variant: `crop_square` outer radius 94.62 units (about 1.97px) with a small 24.62-unit inner radius; `castle`, `home`, `cottage` keep fully square (mitred) outer and inner corners and a mitred roof apex. — [crop_square wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/wght200grad200/20px.svg); [home wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/home/wght200grad200/20px.svg)
- [SVG] Small solid details scale with the stroke: castle window slits are 80 x 120 units at wght400 opsz24, 58 x 137.69 at wght200 GRAD200 opsz20 (width equals stroke width). In FILL 1 the same slits and the arched gate become cut-outs in a solid silhouette. — [castle wght200grad200fill1 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/wght200grad200fill1/20px.svg)

### Inferences
- Recipe to match the font at opsz 20 / wght 200 / GRAD 200 / FILL 0 (derived from the measurements, not published by Google):
  1. Download `…/{icon}/wght200grad200/20px.svg` for two or three neighbouring icons (e.g. `castle`, `cottage`, `home`, `church`) as overlays.
  2. Work in a 960 x 960 artboard mapped to `viewBox="0 -960 960 960"` (y = -960 at top, 0 at bottom), or in a 20 x 20 frame and multiply by 48 on export.
  3. Lay out centrelines on the 20px grid. In the references, wall centrelines sit at quarter-pixel positions such as 1.75px (84 units) because the wght-400 master has 1.5px strokes snapped to half pixels.
  4. Apply a centred stroke of 58 units (1.208px at 20px), mitre joins, butt caps; make door/window solids one stroke (58 units) wide or larger.
  5. Outline the strokes, union into one compound path, no stroke attribute, nonzero winding, no transforms; export as one `<path>`.
  6. Keep building corners square; use roughly a 2px outer radius only where a neighbour icon would round (containers, pills).
- Since the SVG glyph box equals the font's em box and the font is normally set at `font-size` equal to the optical size, an inline SVG sized 20 x 20 with this viewBox should register with the font glyph rendered at 20px. I did not render the font and SVG side by side to verify pixel identity.
- Stroke width is not one constant per variant: single-shape icons such as `crop_square` are heavier (70) than multi-part icons such as `castle`/`home` (58) at the same settings. For town icons, 58 is the right target because the closest neighbours are building glyphs.
- If the app might later change weight/grade, a single static custom path will not follow; each setting needs its own expanded outline (centrelines can be reused, only the stroke width changes).

### Gaps
- Google does not publish stroke widths per weight/grade/optical size; all numbers above are my measurements on two icons plus spot checks.
- I did not inspect the variable font tables directly (units per em, how opsz interpolates between 20 and 24), so intermediate optical sizes are unverified.
- The developers.google.com guide lists the opsz default inconsistently (48 in one place, 24 in another), per the fetch summary. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)

## What do Google's guidelines say about metaphor: literal vs abstract, level of detail, front-facing flat views, filled vs outlined, cultural neutrality?

### Takeaway
Google's stated position is: reduce to the minimal form that keeps the essential characteristic, do not be overly literal, be bold and geometric, face forward with no perspective, keep one consistent style per set, and check metaphors for cross-cultural meaning. The guidance on metaphor selection itself is thin and mostly comes from one designer interview.

### Cited Findings
- [P] Character: icons are "designed to be simple, modern, friendly, and sometimes quirky"; "each icon must strictly adhere to guidance while still expressing essential characteristics". M2 wording: "Each icon is reduced to its minimal form"; shapes "are bold and geometric" with "a symmetrical and consistent look". — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Simplification: "Simplify icons for greater clarity and legibility" / "Don't be overly literal. Avoid complex icons." The illustrating pair is a plain front-view boat versus a boat with sails, mast and flag. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Boldness: "Make icons graphic and bold" / "Don't use delicate or loose organic shapes" (M2: "Don't use delicate, thin stroke weights"; "Don't use gestural or loose organic shapes"). — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- [P] Flat, front-facing: "Make icons face forward" / "Don't tilt, rotate, or make icons appear dimensional". The illustrating images are captioned "Building icon using flat shapes" (do) and "Building icon in isometric perspective" (don't), so Google's own example for this rule is a building. — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons)
- [P] Consistency: "Use and maintain a consistent visual style throughout one icon set" / "Avoid mixing styles for one icon set". Also "Apply weights consistently" / "Don't mix different weights". — [M3 Designing icons](https://m3.material.io/styles/icons/designing-icons); [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] Outlined vs filled: Outlined symbols "use stroke and fill attributes for a light, clean style that works well in dense UIs". "For optimal legibility and recognition, some symbols should remain filled, such as full body human icons or proprietary icons." Fill "can be used to convey a state of transition, such as unfilled and filled states" (e.g. selected navigation item). — [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] Small sizes: simple symbols can stand alone at any size; "Complex icons, which are highly detailed or have multiple parts" should have a text label below 20dp. — [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] Cultural neutrality: "Consider cultural interpretations of symbols. In many western cultures, owls represent wisdom, while some eastern cultures view them as a negative omen." Test across age groups, cultures and languages; use labels when icons are abstract; locales may prefer cart vs bag vs basket. — [M3 Applying icons](https://m3.material.io/styles/icons/applying-icons)
- [P] Metaphor selection (Sehee Lee, May 11, 2022): "The key is to capture the essence of the term or action"; find "intuitive, actionable and easily understood metaphors"; this ideation is "the most time consuming part". Goal: iconography that is "socially unbiased and universally applicable". Example: the `4k` icon was redrawn after a Cyrillic reader reported it could be read as a secret-police reference. — [Material Icons: Sehee Lee](https://m3.material.io/blog/material-icons-sehee-lee-interview)
- [P] Launch post (Apr 19, 2022): the icons "were designed to be minimal and universally recognizable across different cultures and languages". — [Introducing Material Symbols](https://m3.material.io/blog/introducing-symbols)

### Inferences
- Google publishes no explicit "literal vs abstract" rule beyond "don't be overly literal". In practice (see next section) place icons are literal but archetypal: one recognisable silhouette trait per building type, drawn as a front elevation.
- For a set of tier icons that must differ from each other, the guidance implies varying the silhouette (roofline, number of masses) rather than adding interior detail, since detail is the first thing the rules tell you to remove.

### Gaps
- No Google statement was found on depicting hierarchy or rank within a family of related icons (e.g. small/medium/large place).
- No Google statement specific to historical or culturally specific architecture was found; the religious-building icons show the practice but there is no written rationale.

## Which existing Material Symbols depict buildings and settlements, and how are they constructed?

### Takeaway
The set has a deep bench of single-building icons, including explicitly medieval ones (`castle`, `fort`) and rustic ones (`cottage`, `cabin`, `gite`, `chalet`), but only two settlement-like glyphs (`holiday_village`, `location_city`) and nothing for village/town/market as such. Nearly all are symmetric front elevations built from orthogonal and 45-degree segments with square corners, a door cut as an open notch or arch at the baseline, and windows as small solid squares or dots.

### Cited Findings
All names below returned HTTP 200 for the Material Symbols Outlined SVG on 2026-11-25 and appear in the Google Fonts icon metadata; descriptions are **[SVG]** observations of the `wght200grad200/20px` rendering, with extents from the `default/24px` path. Per-icon URL: `https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/{name}/default/24px.svg`; index: [Google Fonts icon metadata](https://fonts.google.com/metadata/icons?key=material_symbols&incomplete=true); browse: [fonts.google.com/icons](https://fonts.google.com/icons).

Historic / fortified
- `castle` (category Maps; tags include medieval, fortress, battlement, turrets, kingdom, royal): one closed outline. Tall central keep with four merlons, lower flanking walls each ending in one raised merlon at the outer edge, semicircular arched gate open to the baseline, two vertical slit windows as solid rectangles. Entirely horizontal/vertical segments (46 H/V, 0 diagonals) plus the arch. 22dp wide x 18dp tall (1..23, 3..21): it uses the padding beyond the 20dp live area. — [castle SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/castle/default/24px.svg)
- `fort` (Maps; same tag family plus military, walls): two towers whose crenellated heads flare outward on 45-degree chamfers (machicolation look) and whose bases flare again, joined by a lower curtain wall with the same arched gate as `castle`. No windows. 22 x 18dp. — [fort SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/fort/default/24px.svg)
- `chess_rook` (tags castle, tower): chess-piece tower with crenellated top and flared base; reads as a game piece, not a building.
- `swords`, `shield`, `crown`: medieval-adjacent object icons (crossed swords; heater shield outline; three-point crown with ball finials and a separate base bar).

Religious (each has landmark/worship tags)
- `church`: central gabled nave with a Latin cross on the apex, lower side wings with sloped shoulders, solid round window, arched door. 20 x 21dp.
- `mosque`: onion dome with point, two minarets with solid teardrop finials, stepped wall, arched door. Spans the full 24dp width (0..24).
- `synagogue`: gabled centre with round window and arched door, flanked by two round-topped towers.
- `temple_buddhist`: tiered roof with upturned eaves and a triangular finial, arched door.
- `temple_hindu`: stepped, tapering tower (shikhara) with horizontal bands, low flanking walls with raised ends, arched door. All straight segments.
- `prayer_times`: eight-point star with crescent and star (symbol, not building).

Rustic / vernacular dwellings
- `cottage` (Travel; tags countryside, rural, village, small house): gable-front house whose roof is a chevron overshooting the walls (overhanging eaves), a chimney stub on the left slope with a separate S-curl of smoke above, rectangular door notch at the baseline. 22 x 20dp. — [cottage SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/cottage/default/24px.svg)
- `cabin`: same silhouette, eaves, chimney and smoke as `cottage`, but the wall is filled with horizontal log lines instead of a door.
- `gite` (Travel): the one long, low building: a rectangular range with a solid (filled) pitched roof and chimney on the left and a gabled end bay on the right. It shows the long side and a gable together, a mild exception to strict front view. 20 x 15dp. — [gite SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/gite/default/24px.svg)
- `chalet`: small gabled house with door, lower left, plus a snowflake upper right.
- `bungalow`: narrow, steep-gabled house with one window and a door, noticeably smaller than its neighbours (15.6 x 18dp).
- `house`: wide gable with overhanging eaves, chimney on the right slope, arched (round-topped) door.
- `houseboat`: small gabled house on a hull line above two wavy water lines.
- `camping`: A-frame tent with poles crossing at the apex and a triangular door flap; all diagonals. (`tent` does not exist as a name; `festival` and `camping` are the tents.)
- `fence` (three pointed pickets, two rails), `gate` (double-leaf round-topped gate between two posts), `pergola`, `deck` (parasol with two chairs): yard/boundary furniture, front view.
- `agriculture` (tractor), `wheat` (ear of wheat on a diagonal), `forest` (two overlapping conifers), `park` (one conifer): rural context icons.

Generic / modern dwellings
- `home`: the minimal archetype: five-sided house outline (two walls, two roof slopes meeting in a mitred apex) with a rectangular door notch open at the baseline. One outline, 16 x 18dp (4..20, 3..21), no eaves, no chimney. — [home SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/home/default/24px.svg)
- `other_houses`: gable house with overhanging eaves and three dots inside (an ellipsis, "more houses").
- `villa`: modern mono-pitch (single-slope) block with a lower wing and a round-topped element; asymmetric.
- `garage_home`, `house_siding`, `roofing`, `foundation`, `family_home` (heart inside), `night_shelter` (bed inside), `food_bank` (cutlery inside), `house_with_shield`, `location_home`, `home_app_logo`: all reuse the `home`/`house` outline as a container with one symbol inside or one structural part emphasised.
- `shield_with_house`: shield outline containing a gable roof and door.

Settlement / multiple buildings
- `holiday_village` (Travel; tags village, settlement, town, houses, group): one gable-front house at left with a square window and a door, and two repeated roof-and-wall outlines stepping back to the right, so it reads as a row of identical houses. 20 x 16dp. This is the set's only "group of houses" glyph. — [holiday_village SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/holiday_village/default/24px.svg)
- `location_city` (tags landmark): three abutting towers, the centre one taller with a pointed (45-degree) top, the right one lower; square solid windows on a regular grid; no door. 18 x 19dp. — [location_city SVG](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/location_city/default/24px.svg)
- `apartment`: stepped slab block with a window grid. `domain` and `business` (identical geometry in my measurements): a tall block beside a wider low block with window grid/dots. `corporate_fare`, `source_environment`, `home_work` (house plus office tower), `emoji_transportation` (tower plus car), `enterprise` (briefcase), `tenancy` (node graph): office/organisation metaphors, modern.

Civic / commercial / landmark
- `account_balance`: classical front: triangular pediment, three columns, base bar. Parts are separate strokes, not one closed outline. 20 x 20dp.
- `museum`: house-shaped pedimented outline containing a letter M, on a base line.
- `storefront`: scalloped striped awning over a box. `store`: flat bar, trapezoid awning, box with door. `local_convenience_store`: storefront with "24". `local_mall`: shopping bag.
- `warehouse`: wide low shed with shallow roof, large door opening containing stacked boxes.
- `factory`: sawtooth roof, tapered chimney at right, three solid window slots.
- `stadium`: elliptical bowl drawn in perspective with three pennants above; an exception to the flat rule.
- `festival`: circus/marquee tent with scalloped valance and striped side panels; the curviest building icon (56 curve segments).
- `things_to_do`: domed pavilion on a base with a flag. `attractions`: Ferris wheel. `school`: mortarboard, not a building. `hotel`: bed. `local_hospital`: cross in a square. `local_post_office`: mailbox and envelope.
- `cell_tower`: lattice A-frame mast with radiating signal arcs; the only "tower" structure.
- Markers: `flag`, `tour` (swallowtail flag with dot), `signpost` (two-arm fingerpost), `mountain_flag`, `location_on`, `home_pin`.

Confirmed absent (HTTP 404 for the Outlined default 24px SVG on 2026-11-25): `tent`, `lighthouse`, `windmill`, `tower`, `barn`, `bridge`, `tunnel`, `fortress`, `palace`, `hut`, `farm`, `village`, `town`, `city`, `shrine`, `pagoda`, `monument`, `fountain`, `water_well`, `mill`, `inn`. — [example 404](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/windmill/default/24px.svg)

Cross-cutting construction conventions [SVG]
- View: straight-on front elevation, bilaterally symmetric for almost every religious, fortified and dwelling icon. Exceptions: `gite`, `villa`, `stadium`, `holiday_village` (overlap implies depth).
- Geometry: horizontals, verticals and 45-degree diagonals dominate. Roof pitches are 45 degrees or the shallower pitch of `home` (rise 180 over run 240 units, about 37 degrees). Curves are reserved for arches, domes, awnings and smoke.
- Corners: square/mitred in the Outlined style for buildings; the 2dp exterior radius appears on containers and soft objects, not on walls or roofs.
- Doors: a notch in the outline open at the baseline, so wall, roof and door are one continuous stroke. Rectangular for plain houses, semicircular-arched for `castle`, `fort`, `church`, `mosque`, `synagogue`, temples and `house`.
- Windows: small solid squares (`bungalow`, `holiday_village`, `location_city`, `apartment`), solid dots (`church`, `synagogue`), or one-stroke-wide solid slits (`castle`). Never mullioned.
- Element count: typically 3 to 7 subpaths; the densest building icons are window-grid blocks (`apartment`, `domain`: 12 subpaths). Rustic/historic icons signal type with exactly one or two traits: crenellation, cross, chimney smoke, log lines, snowflake.
- Size signals importance: `castle`, `fort`, `cottage`, `cabin`, `house`, `other_houses`, `festival` are 22dp wide (into the padding); `home` is 16dp and `bungalow` 15.6dp wide.
- Ground line: buildings sit on y = 21dp (3dp above the bottom) in most cases, with no separate ground stroke; `account_balance` and `museum` add a base bar.

### Inferences
- Vocabulary available for fantasy tiers, staying inside the set's idiom: crenellation and arched gate (from `castle`/`fort`) signal seat of power; overhanging eaves, chimney and smoke (`cottage`) signal rural; repeated receding gables (`holiday_village`) signal a cluster; a taller central mass among lower ones (`location_city`) signals urban rank; scalloped awning (`storefront`, `festival`) signals market.
- A plausible, set-consistent ladder (my suggestion, not from a source): village = one or two `cottage`-style gables; market town = gable row plus an awning or market-cross element; provincial seat = gabled town mass with one crenellated tower; capital = `castle`-like keep with flanking towers and a pennant; ward/district = a single building form inside or beside a wall segment or `fence`/`gate`-style boundary. Each tier should change the silhouette, and width can grow from about 16dp to 22dp as the set itself does between `home` and `castle`.
- The modern-reading features to avoid for a medieval feel are window grids, flat roofs and mono-pitch roofs (`apartment`, `domain`, `location_city`, `villa`). The historic-reading features are merlons, round arches, steep gables, chimneys with smoke and finials.
- `castle` and `fort` are the nearest neighbours a new capital/seat icon will sit beside, so matching their merlon width (2dp solid, 2dp gap at opsz24) and arch radius (2dp inner, 4dp outer in `castle`) is the quickest route to looking native.

### Gaps
- Absence was tested by exact name against one URL pattern; synonyms under other names could exist. I searched metadata names and tags for building/landmark/medieval/village/rural terms and found none beyond those listed.
- Descriptions are from one rendering (Outlined, wght200 GRAD200 opsz20, plus default 24px paths). Rounded and Sharp styles were not inspected.
- Google publishes no per-icon design rationale, so "historic vs modern feel" labels are my reading, supported only by the metadata tags (e.g. `castle` tagged medieval/ancient/fairytale; `cottage` tagged countryside/rural/village).
- `domain` vs `business` identity is based on identical bounding boxes and path lengths, not a byte comparison.

## What practical advice do experienced icon designers give for extending Material Symbols with custom glyphs? (secondary)

### Takeaway
I found no substantive third-party article specifically about extending Material Symbols with custom glyphs; the usable practitioner advice is Google's own designer interview plus generic icon-grid guidance from other systems. Treat this section as weak.

### Cited Findings
- [P, practitioner] Sehee Lee's process (search widely for the metaphor, base shape from keylines/grid/stroke/radii, add essentials, subtract, squint test) is the closest thing to experienced-designer advice and is directly about this set. She attributes the set's consistency to the fact that "using our Material Design metrics and system grid, new icons can easily be created in the Material Design style". — [Material Icons: Sehee Lee](https://m3.material.io/blog/material-icons-sehee-lee-interview) (May 11, 2022)
- [S, search snippet only, page not opened] Figma's help centre has a beginner project for building a reusable 24 x 24 icon grid with layout grid, orthogonals and key shapes as a component. — [Figma help: project overview](https://help.figma.com/hc/en-us/articles/18770195788951)
- [S, search snippet only, page not opened] Streamline's blog covers grids and key shapes for consistent icons, and designing icons in Figma. — [Streamline: grids and keyshapes](https://blog.streamlinehq.com/grids-and-keyshapes); [Streamline: designing icons in Figma](https://blog.streamlinehq.com/designing-icons-in-figma/)
- [S, search snippet only] Figma forum users report the official Material Symbols plugin has limitations (e.g. swapping icons inside component instances); community plugins exist to convert inserted symbols to components. — [Figma forum thread](https://forum.figma.com/ask-the-community-7/google-material-symbols-plugin-19343)
- [S, search snippet only, different icon set] IBM's icon guidelines also use a fixed grid, a uniform 2px stroke and 45-degree angles, which corroborates the general method but is not Material-specific. — [IBM Design Language: UI icons](https://www.ibm.com/design/language/iconography/ui-icons/design/)

### Inferences
- The most reliable "expert" method available is empirical: overlay the new drawing on Google's own SVGs for the same variant and match stroke, corner treatment, baseline (y = 21dp at opsz24), door/window idioms and overall footprint, as measured in the sections above.
- A squint test at the real 20px size against `castle`, `cottage`, `home` and `holiday_village` in a row is the practical acceptance check, following Lee's own description.

### Gaps
- No design-system write-up was found that documents adding custom glyphs alongside Material Symbols (workflow, pitfalls, font vs inline SVG mixing). Two targeted searches returned only Google documentation and generic icon tutorials.
- Secondary items above are from search-result snippets; I did not open those pages, so details and dates are unverified.
