# Material Symbols: variable-font axes and the three styles

Research date: 2026-11-25. Source classes used below:

- **[P-doc]** primary Google documentation (developers.google.com guide, last updated 2024-09-26; google/material-design-icons README).
- **[P-measured]** primary artefacts measured directly for these notes: Google's own static SVG instances served from `fonts.gstatic.com`, and the variable TTF in the google/material-design-icons repository (font version 2.978, `head.modified` 2026-10-19, last `variablefont/` commit 2026-10-23). The numbers are read from Google's files, but the reading and the arithmetic are mine, and they cover only the handful of glyphs named.
- **[S]** secondary (search-engine snippet of a page I could not open, or third-party summary).

Unit convention: every static SVG has `viewBox="0 -960 960 960"` regardless of the nominal size, and the font has 960 units per em. So path units equal font units, and **dp at a given optical size = units / 960 x size** (1 dp = 40 units at 24, 48 units at 20, 24 units at 40, 20 units at 48).

SVG URL pattern used for all measurements (swap style, icon, axis token and size):
`https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200grad200/20px.svg`
Tokens: `default`, `wght100`..`wght700`, `grad200`, `gradN25`, `fill1`, combined as `wght200grad200fill1`; sizes `20px`, `24px`, `40px`, `48px`.

## What is the documented range and default of each axis, and what does each do visually?

### Takeaway
Four axes: FILL 0..1 (default 0), wght 100..700 (default 400), GRAD -50..200 in the font file (default 0; Google's UI and prose examples use -25, 0, 200), opsz 20..48 (default 24 in the font file and README; one passage of the developer guide says 48). Weight and grade both thicken strokes; optical size thins the stroke relative to the em as size rises.

### Cited Findings
- [P-doc] "Symbols are available in three styles and four adjustable variable font axes (fill, weight, grade, and optical size)." — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols) (last updated 2024-09-26)
- [P-doc] FILL: "A single icon can render both unfilled and filled states... The values are 0 for default or 1 for completely filled. Along with the weight axis, the fill also impacts the look of the icon." Intended for state transitions and animation. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] wght: "Weight defines the symbol's stroke weight, with a range of weights between thin (100) and bold (700). Weight can also affect the overall size of the symbol." — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] GRAD: "Weight and grade affect a symbol's thickness. Adjustments to grade are more granular than adjustments to weight and have a small impact on the size of the symbol." Grade can be matched to a text font's grade. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] opsz: "Optical sizes range from 20dp to 48dp. For the image to look the same at different sizes, the stroke weight (thickness) changes as the icon size scales. Optical size offers a way to automatically adjust the stroke weight when you increase or decrease the symbol size." — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] The README lists opsz 20 to 48 (default 24), weight 100 to 700 (default 400 Regular), grade -50 to 200 (default 0), fill default 0. (The fetch tool's summary rendered the fill range as "0 to 100"; I did not see the raw sentence, and the font file says 0..1.) — [google/material-design-icons README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- [P-measured] `fvar` table of `MaterialSymbolsOutlined[FILL,GRAD,opsz,wght].ttf`: FILL min 0 / default 0 / max 1; GRAD -50 / 0 / 200; opsz 20 / 24 / 48; wght 100 / 400 / 700. Seven named instances. — [variablefont directory](https://github.com/google/material-design-icons/tree/master/variablefont)
- [P-doc] The guide's full-range CSS API example agrees with the font file on grade and adds a fifth axis: `Material+Symbols+Outlined:opsz,wght,FILL,GRAD,ROND@20..48,100..700,0..1,-50..200,0..100`, and describes the default static font as "weight 400, optical size 24, round 50, grade 0, fill 0". — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] Conflict inside the same guide: the "Static font" section says the default configuration is "weight at 400, optical size at 48, grade at 0 and fill (also 0.)", while the "Optimize" section says optical size 24. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols); the font file's opsz default is 24 per [variablefont directory](https://github.com/google/material-design-icons/tree/master/variablefont)
- [P-measured] FILL 1 on `crop_square` keeps exactly the same outer contour and drops the inner counter (default 24: outer rounded square 120..840 only). — [crop_square fill1 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/fill1/24px.svg)
- [P-measured] Google serves static SVGs only at discrete stops: `wght250`, `grad100` and `gradN50` return HTTP 404, while wght 100..700 in hundreds and grades N25 / 0 / 200 at sizes 20 / 24 / 40 / 48 return 200. — e.g. [remove wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200grad200/20px.svg)

### Inferences
- The "-25 vs -50" grade minimum is a documentation/UI versus font-file difference, not a real disagreement about behaviour: the font and the CSS API accept -50; Google's prose example and its pre-rendered SVG stops use -25.
- ROND appears only in the developer guide's CSS API examples. The GitHub Outlined TTF has no ROND axis (four axes only), so ROND is either served only through the Fonts API build or belongs to a newer build than the repository file. Unverified.

### Gaps
- m3.material.io icon pages and fonts.google.com Knowledge pages are JavaScript-rendered and returned only a title to the fetch tool; no text from them is used here.
- What ROND does, and whether the API honours it for all three families, was not tested.

## How thick is the stroke at wght 100..700 on a 24 dp icon? How does GRAD 200 alter that at wght 200?

### Takeaway
No Google document found gives stroke thickness per weight; the numbers below are measured from Google's static SVGs of the `remove` (minus bar) glyph. At opsz 24, GRAD 0 the bar is 0.7 / 1.0 / 1.5 / 2.0 / 2.275 / 2.65 / 3.15 dp for wght 100..700. GRAD 200 adds a flat 26 units (0.65 dp at 24) at wght 100, 200 and 400, taking wght 200 from 1.0 dp to 1.65 dp, roughly what wght 330 would give.

### Cited Findings
- [P-measured] `remove` bar thickness, Outlined, FILL 0, GRAD 0. Font units, then dp at that optical size:

| wght | opsz 20 | opsz 24 | opsz 40 | opsz 48 |
|---|---|---|---|---|
| 100 | 20 u = 0.42 dp | 28 u = 0.70 dp | 24 u = 1.00 dp | 22 u = 1.10 dp |
| 200 | 32 u = 0.67 dp | 40 u = 1.00 dp | 33.84 u = 1.41 dp | 30.76 u = 1.54 dp |
| 300 | 52 u = 1.08 dp | 60 u = 1.50 dp | 50.26 u = 2.09 dp | 45.38 u = 2.27 dp |
| 400 | 72 u = 1.50 dp | 80 u = 2.00 dp | 66.66 u = 2.78 dp | 60 u = 3.00 dp |
| 500 | 83 u = 1.73 dp | 91 u = 2.28 dp | 75.76 u = 3.16 dp | 68.14 u = 3.41 dp |
| 600 | 98 u = 2.04 dp | 106 u = 2.65 dp | 88.14 u = 3.67 dp | 79.22 u = 3.96 dp |
| 700 | 118 u = 2.46 dp | 126 u = 3.15 dp | 104.66 u = 4.36 dp | 94 u = 4.70 dp |

  — [remove default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/default/24px.svg), [remove wght200 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200/24px.svg), and the same pattern for other tokens
- [P-measured] Effect of grade on the same bar:

| setting | opsz 20 | opsz 24 | opsz 40 | opsz 48 |
|---|---|---|---|---|
| wght 100, GRAD -25 | 15 u = 0.31 dp | 23 u = 0.58 dp | 22.34 u = 0.93 dp | 22 u = 1.10 dp |
| wght 100, GRAD 200 | 46 u = 0.96 dp | 54 u = 1.35 dp | 41.33 u = 1.72 dp | 35 u = 1.75 dp |
| wght 200, GRAD -25 | 25.84 u = 0.54 dp | 33.84 u = 0.85 dp | 31.02 u = 1.29 dp | 29.62 u = 1.48 dp |
| wght 200, GRAD 200 | 58 u = 1.21 dp | 66 u = 1.65 dp | 51.18 u = 2.13 dp | 43.76 u = 2.19 dp |
| wght 400, GRAD -25 | 62 u = 1.29 dp | 70 u = 1.75 dp | 60 u = 2.50 dp | 55 u = 2.75 dp |
| wght 400, GRAD 200 | 98 u = 2.04 dp | 106 u = 2.65 dp | 84 u = 3.50 dp | 73 u = 3.65 dp |
| wght 700, GRAD 200 | 128 u = 2.67 dp | 136 u = 3.40 dp | 106 u = 4.42 dp | 91 u = 4.55 dp |

  — [remove wght200grad200 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200grad200/24px.svg), [remove grad200 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/grad200/24px.svg), [remove wght200gradN25 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200gradN25/24px.svg)
- [P-measured] The same thicknesses appear in other simple glyphs at the checked settings: `add` arms are 80 u at default 24, 40 u at wght 200 / 24, 58 u at wght 200 GRAD 200 / 20, 66 u at wght 200 GRAD 200 / 24; `circle` ring is 80 u at default 24, 72 u at default 20, 58 u at wght 200 GRAD 200 / 20; `close` diagonals work out to about 79 u at default 24 and about 58 u at wght 200 GRAD 200 / 20. — [add wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/add/wght200grad200/20px.svg), [circle wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/circle/wght200grad200/20px.svg), [close wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/close/wght200grad200/20px.svg)
- [P-measured] Weight and grade also change the glyph's footprint. `remove` bar length at opsz 24: 456 u (wght 100), 480 u (200), 520 u (300), 560 u (400), 628 u (700); at wght 200 GRAD 200 it is 544 u. The closed shapes grow outward from a nearly fixed inner edge: `circle` at opsz 20 has inner radius 312 u at both wght 200 and wght 400, with outer radius 344 u and 384 u; `check_box_outline_blank` at opsz 20 keeps its inner edge at 216 u for wght 200 with GRAD 0 and GRAD 200, while the outer edge moves from 184 u to 158 u. — [circle wght200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/circle/wght200/20px.svg), [check_box_outline_blank wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_box_outline_blank/wght200grad200/20px.svg)

### Inferences
- On a 24 dp icon the default weight 400 is the classic 2 dp Material stroke, wght 200 is exactly half of it (1 dp) and wght 300 is 1.5 dp. Steps above 400 are smaller (about 0.3 to 0.5 dp each).
- GRAD 200 is not "more granular" in magnitude at its extreme: at opsz 20 and 24 it adds 26 u at wght 100, 200 and 400, which is larger than the wght 200 to 300 step (20 u). wght 400 GRAD 200 has the same bar thickness as wght 600 GRAD 0 (98 u at opsz 20, 106 u at opsz 24). Near the heavy end the grade effect shrinks to 10 u (wght 700 at opsz 20 and 24), and at wght 700 opsz 48 GRAD 200 is slightly thinner than GRAD 0 (91 u vs 94 u), which looks like a clamp or master anomaly.
- By linear interpolation between the wght 300 and 400 rows, wght 200 GRAD 200 equals about wght 330 GRAD 0 in bar thickness at both opsz 20 and 24. The difference from simply choosing wght 300 to 350 would lie in footprint and corner radii, which I did not compare.
- Grade's documented purpose (fine compensation, e.g. -25 for light-on-dark) corresponds to a small step: GRAD -25 removes 5 to 10 u (0.1 to 0.25 dp).

### Gaps
- No Google source states stroke thickness per weight in dp; all figures are measurements of a few geometric glyphs (`remove`, `add`, `circle`, `close`, `crop_square`, `check_box_outline_blank`). Complex pictographic icons were not measured.
- Intermediate grade values (e.g. 100) exist only in the variable font and were not measured.

## How does opsz 20 differ from 24, 40, 48 in stroke weight and detail? What does Google recommend for small sizes and for dark backgrounds?

### Takeaway
At wght 400 the stroke is 1.5 dp at opsz 20, 2 dp at 24, about 2.78 dp at 40 and 3 dp at 48: thicker in dp as size grows, but thinner as a fraction of the em (7.5%, 8.3%, 6.9%, 6.25%). opsz 20 also draws shapes in a proportionally smaller live area. For dark backgrounds Google recommends a low (negative) grade; I found no explicit numeric recommendation for small sizes beyond using the matching optical size.

### Cited Findings
- [P-measured] Default-weight stroke by optical size (`remove`): 72 u = 1.5 dp at 20; 80 u = 2 dp at 24; 66.66 u = 2.78 dp at 40; 60 u = 3 dp at 48. At wght 200: 0.67, 1.0, 1.41, 1.54 dp. — [remove default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/default/20px.svg), [remove default 48px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/default/48px.svg)
- [P-measured] Footprint shrinks at opsz 20. `check_box_outline_blank` outer box: 672 u = 14 dp of 20 (70% of the em) at opsz 20 versus 720 u = 18 dp of 24 (75%) at opsz 24. `circle` outer diameter: 768 u = 16 dp of 20 (80%) versus 800 u = 20 dp of 24 (83%). `remove` bar: 496 u = 10.3 dp at 20 versus 560 u = 14 dp at 24. — [check_box_outline_blank default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_box_outline_blank/default/20px.svg), [circle default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/circle/default/20px.svg)
- [P-measured] Corner radius tracks stroke: `check_box_outline_blank` outer radius is 72 u (1.5 dp) at opsz 20 and 80 u (2 dp) at opsz 24; `crop_square` is 80 u at 24, 66.67 u (2.78 dp) at 40, 60 u (3 dp) at 48. Inner corners are square at wght 400 and above. — [crop_square default 48px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/default/48px.svg)
- [P-doc] Dark backgrounds: "Low emphasis (e.g. -25 grade): To reduce glare for a light symbol on a dark background, use a low grade." High emphasis: "(e.g. 200 grade): To highlight a symbol, increase the positive grade." — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] The README suggests grade -50 for reversed contrast such as white icons on black (as summarised by the fetch tool; raw wording not seen). — [google/material-design-icons README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- [P-doc] Google's CSS class sets `font-size: 24px` as the "Preferred icon size". — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [S] A third-party pull request states that the `@material-symbols/svg-*` npm packages carry only the 48 px optical size, whose strokes look thinner when scaled down. Search-snippet only, not opened. — [WayfarerLabs/agention PR 167](https://github.com/WayfarerLabs/agention/pull/167)

### Inferences
- The opsz axis has masters or pinned stops at 20, 24, 40 and 48 whose default strokes are 1.5, 2, 2.67-2.78 and 3 dp; values between follow the font's interpolation.
- Scaling a 48-opsz outline down to 20 px would give a 1.25 px stroke where the opsz 20 design gives 1.5 px, which is the legibility reason for the axis.
- In browsers `font-optical-sizing: auto` ties opsz to font-size in CSS px, so a 20 px icon gets opsz 20 unless `font-variation-settings` pins it. This is general variable-font behaviour and was not tested here.

### Gaps
- No evidence gathered on detail simplification (dropped interior features) between opsz 20 and 48; only geometric glyphs were measured, and they show spacing and stroke changes, not removed details.
- No Google statement found recommending a specific weight or grade for small sizes.

## How do Outlined, Rounded and Sharp differ in corner radius and terminals?

### Takeaway
In the glyphs measured, Outlined has rounded outer corners (radius equal to the stroke, 2 dp at default 24) with square inner corners and flat stroke ends; Rounded keeps the same box corners but gives open strokes fully round ends; Sharp has zero-radius corners and flat ends. Google's own prose on the styles was reachable only through search snippets.

### Cited Findings
- [P-measured] `crop_square`, default 24. Outlined: outer rounded square with 80 u (2 dp) radius, inner counter a plain square (path `...Zm0-80h560v-560H200v560Z`). Rounded: byte-identical path to Outlined. Sharp: `M120-120v-720h720v720H120Zm80-80h560v-560H200v560Z`, all corners square. — [outlined](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/default/24px.svg), [rounded](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsrounded/crop_square/default/24px.svg), [sharp](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolssharp/crop_square/default/24px.svg)
- [P-measured] `remove`, default 24. Outlined and Sharp: identical plain rectangle `M200-440v-80h560v80H200Z` (flat ends). Rounded: same 200..760 extent and 80 u thickness but semicircular ends of radius 40 u (half the stroke). At wght 200 GRAD 200 opsz 20 the Rounded bar is 58 u thick with 29 u end radius. — [outlined](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/default/24px.svg), [rounded](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsrounded/remove/default/24px.svg), [sharp](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolssharp/remove/default/24px.svg)
- [P-measured] At light weights Outlined and Rounded round the inner corners too: `crop_square` wght 200 / 24 has outer radius 64.62 u and inner radius 24.62 u; at wght 100 the inner radius is 32 u. At wght 300 the inner radius is about 12.3 u; at 400 and up it is 0. — [crop_square wght200 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/wght200/24px.svg)
- [P-doc] The README says Material Symbols ship as three variable fonts, Outlined, Rounded and Sharp, with no separate Filled family (the FILL axis covers it) and no two-tone. — [google/material-design-icons README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- [S] Search snippet of Google's launch post: "Rounded Symbols use a corner radius that pairs well with brands that use heavier typography, curved logos, or circular elements to express their style." Page itself did not render for the fetch tool. — [Introducing Material Symbols](https://material.io/blog/introducing-symbols) (April 2022 per the README's dating of the launch)
- [S] Search snippet attributed to Google: "Sharp symbols display corners with straight edges, for a crisp style that remains legible even at smaller scales." — [Google Fonts Knowledge glossary: Material Symbols](https://fonts.google.com/knowledge/glossary/material_symbols)
- [S] Search snippet of the Material 2 system icons page: corner radii are 2 dp by default, interior corners square, shapes 2 dp wide or less get no rounded corners, standard stroke 2 dp. Page did not render for the fetch tool. — [Material Design 2 system icons](https://material.io/design/iconography/system-icons.html)
- [S] A DeepWiki summary claims Outlined has "no corner radius" and flat terminals. This contradicts the measured Outlined `crop_square`, which has a 2 dp outer radius. — [DeepWiki style variants](https://deepwiki.com/google/material-design-icons/2.2-style-variants); contradicted by [outlined crop_square](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/default/24px.svg)

### Inferences
- Outlined follows the Material 2 rule set: 2 dp exterior radius, square interiors, butt terminals. Rounded differs mainly at stroke ends and (probably) at joins and interior corners of open shapes; Sharp removes all radii.
- Because Outlined and Sharp `remove` are identical and Outlined and Rounded `crop_square` are identical, the three families visibly share glyphs for simple shapes; differences concentrate in icons with open strokes or many corners.

### Gaps
- Only two glyphs were compared across styles. Whether Rounded uses a larger corner radius than Outlined on other shapes, and how joins differ, is unmeasured.
- No primary page text obtained for the style descriptions (m3.material.io and fonts.google.com are script-rendered).

## How is the font built: units per em, advance width, ligature names, and `icon_names` subsetting?

### Takeaway
960 units per em, every glyph 960 wide (one shared advance), icon names resolved by required-ligature substitution in GSUB, with codepoints in the Private Use Area as fallback. `icon_names` is an alphabetically sorted, comma-separated list that makes the CSS API serve a font containing only those icons.

### Cited Findings
- [P-measured] `MaterialSymbolsOutlined[FILL,GRAD,opsz,wght].ttf` (10,744,832 bytes): `unitsPerEm` 960; `hhea` ascender 1056, descender -96, line gap 0; `numberOfHMetrics` 1 with advance 960 (all glyphs monospaced at one em); 6,653 glyphs; font bounding box (-12, -91)..(972, 961); tables include `fvar`, `gvar`, `avar`, `HVAR`, `STAT`, `GSUB`; name "Material Symbols Outlined Regular", Version 2.978. — [variablefont directory](https://github.com/google/material-design-icons/tree/master/variablefont)
- [P-measured] GSUB feature list is `rlig` and `rclt` (required ligatures and required contextual alternates); there is no `liga` feature tag in this file. — [variablefont directory](https://github.com/google/material-design-icons/tree/master/variablefont)
- [P-measured] File sizes: Outlined TTF 10.7 MB / WOFF2 4.0 MB; Rounded 15.2 MB / 5.4 MB; Sharp 8.9 MB / 3.5 MB. The `.codepoints` index has 4,304 lines (e.g. `arrow_forward e5c8`, `home e9b2`, `remove e15b`, `crop_square e3c6`); codepoints sit in U+E000 to U+F8FF. — [variablefont directory](https://github.com/google/material-design-icons/tree/master/variablefont)
- [P-doc] Ligatures: "allows rendering of an icon glyph by using its textual name... in your HTML you will have arrow_forward to represent an icon, instead of &#xE5C8;. For other icons, use the snake case of the icon name." Codepoints are the fallback for browsers without ligature support. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] `icon_names`: "Subset the font to only include the relevant icons for your application using the &icon_names query parameter, using an alphabetically sorted comma-separated list of icon names (ligatures.)" Example payloads: default "loads all 3,800+ icons. Font payload: 295 KB" versus `&icon_names=home,palette,settings` at 1.7 KB; full variable ranges 7.9 MB versus 2.6 KB for a specific axis combination plus `icon_names`. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] "Ensure the CSS request includes &display=block to prevent a flash of unstyled text content (FOUC) showing the ligatures until the font loads." — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-measured] A live request `css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20,200,0,200&icon_names=home,remove,search&display=block` returned one `@font-face` (`font-weight: 200`, `font-display: block`, WOFF2 kit URL, `v387`) plus the `.material-symbols-outlined` class with `font-size: 24px; line-height: 1; -webkit-font-feature-settings: 'liga'`. — [Google Fonts CSS API request](https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20,200,0,200&icon_names=home,remove,search&display=block)
- [P-doc] Icon counts differ within Google's own page: "over 2,500 glyphs" in the introduction, "3,800+ icons" in the optimisation section. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)
- [P-doc] npm packages (`material-symbols`, `@material-design-icons/*`) are maintained by a third party (marella); Google "does not monitor or vet these packages". Licence is Apache 2.0. — [google/material-design-icons README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)

### Inferences
- The SVG `viewBox="0 -960 960 960"` is the font's em square with the baseline at the bottom edge, so SVG path coordinates are glyph coordinates with y negated. A 24 px icon therefore has 40 font units per pixel and a 20 px icon 48.
- The 6,653 glyph count exceeds the 4,304 named icons because the font also needs glyphs for the letters, digits and underscore that spell ligature names, and probably alternates; the breakdown was not checked.
- The stylesheet requests `'liga'` while the repository TTF exposes `rlig`; required ligatures are on by default, so names resolve regardless. The API-served subset may be built differently from the repository file.

### Gaps
- GSUB lookups were not decoded (only feature tags and lookup types read), so the role of `rclt` is unknown.
- Behaviour of unsorted `icon_names` lists was not tested.

## Are there known inconsistencies in the set?

### Takeaway
Yes, at three levels: Google's documentation contradicts itself on defaults and counts; individual glyphs have had interpolation bugs; and measurement shows at least one glyph (`crop_square`) whose opsz 20 stroke is heavier than its neighbours'. The set also inherits its designs from Material Icons.

### Cited Findings
- [P-doc] Material Symbols was "introduced in April 2022, built on variable font technology"; Material Icons is the classic set, no longer updated since 2022; both share the same underlying designs. — [google/material-design-icons README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- [P-measured] At opsz 20, `crop_square` has a thicker stroke than other glyphs at the same setting: 84 u (1.75 dp) at wght 400 versus 72 u (1.5 dp) for `remove`, `add`, `circle` and `check_box_outline_blank`; 44 u versus 32 u at wght 200; 70 u (1.46 dp) versus 58 u (1.21 dp) at wght 200 GRAD 200. At opsz 24, 40 and 48 it matches the others (80, 66.67, 60 u). Its outer box stays at 120..840 at opsz 20 where `check_box_outline_blank` shrinks to 144..816. — [crop_square default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/default/20px.svg) versus [check_box_outline_blank default 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_box_outline_blank/default/20px.svg)
- [P-measured] Small asymmetries appear at off-default settings: `add` at wght 200 GRAD 200 opsz 20 has its vertical arm centred on x = 480 but its horizontal arm on y = 481 (edges 452 and 510). `crop_square` paths carry a stray zero-area subpath (`Zm0 0v-560 560Z`). — [add wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/add/wght200grad200/20px.svg)
- [P-measured] Grade is not monotonic everywhere: `remove` at wght 700, opsz 48 is 94 u at GRAD 0 and 91 u at GRAD 200. — [remove wght700grad200 48px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght700grad200/48px.svg)
- [S] Issue 1334: `diversity_1` was deformed at weights 100 to 300 because of inconsistent contour start points across masters; reported fixed in source June 2022 and in the TTFs by February 2023. Search-snippet summary, issue not opened. — [google/material-design-icons issue 1334](https://github.com/google/material-design-icons/issues/1334)
- [S] Issue 1480: downloaded SVGs did not follow the selected optical size (closed). Other reports: issue 1735 (icons missing from fonts.google.com/icons), issue 1542 (very large WOFF). Search-snippet summaries only. — [issue 1480](https://github.com/google/material-design-icons/issues/1480), [issue 1735](https://github.com/google/material-design-icons/issues/1735), [issue 1542](https://github.com/google/material-design-icons/issues/1542)
- [P-doc] Documentation inconsistencies: default opsz stated as both 48 and 24; icon count as both "over 2,500" and "3,800+"; grade minimum -25 in prose versus -50 in the API range example. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)

### Inferences
- Per-glyph deviation at opsz 20 means "stroke thickness at a given setting" is a norm, not a guarantee; any icon intended to sit beside Material Symbols should be compared with several neighbours, not one.
- Since designs were carried over from Material Icons (a single 24 dp, 2 dp-stroke design per style), the other weights and optical sizes are later additions per glyph, which is a plausible origin for per-glyph drift. Google does not say this.

### Gaps
- No Google statement found listing icons that break the grid or that were left unchanged from Material Icons. GitHub issues were seen only as search snippets (the `gh` CLI was unavailable).
- I did not survey the set for off-grid icons; the `crop_square` finding came from a sample of six glyphs.

## The target configuration: Outlined, opsz 20, wght 200, GRAD 200, FILL 0, compared with the default (opsz 24, wght 400, GRAD 0)

### Takeaway
At this setting a normal stroke is 58 font units, which is 1.21 dp on a 20 dp icon: about 60% of the default's 2 dp in absolute terms and 6.0% of the em against 8.3%. Shapes are drawn slightly smaller within the em, outer corners keep a radius near 1.7 dp while inner corners gain a small 0.5 dp radius, and terminals stay flat.

### Cited Findings
- [P-measured] Stroke: `remove` 58 u, `add` 58 u, `circle` ring 58 u, `check_box_outline_blank` 58 u, `close` about 58 u (41.3 u offset on the diagonal). 58 / 960 x 20 = 1.21 dp. Default: 80 u = 2.0 dp at 24. — [remove wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200grad200/20px.svg), [remove default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/default/24px.svg)
- [P-measured] How it is composed at opsz 20: wght 200 alone is 32 u (0.67 dp); GRAD 200 adds 26 u, giving 58 u. Neighbours at opsz 20, GRAD 0: wght 300 = 52 u (1.08 dp), wght 400 = 72 u (1.5 dp). — [remove wght200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght200/20px.svg), [remove wght300 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/remove/wght300/20px.svg)
- [P-measured] Footprint, target versus default. `remove` bar: 240..720 = 480 u (10 dp of 20, 50% of em) versus 200..760 = 560 u (14 dp of 24, 58%). `check_box_outline_blank` outer box: 158..802 = 644 u (13.4 dp, 67%) versus 720 u (18 dp, 75%). `circle` outer diameter: 752 u (15.7 dp, 78%) versus 800 u (20 dp, 83%). `add` arms span 248..712 = 464 u versus 200..760 = 560 u. — [check_box_outline_blank wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_box_outline_blank/wght200grad200/20px.svg), [circle wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/circle/wght200grad200/20px.svg), [add default 24px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/add/default/24px.svg)
- [P-measured] Corners: `check_box_outline_blank` at the target has outer radius 82.62 u (1.72 dp) and inner radius 24.62 u (0.51 dp); the default has outer radius 80 u (2 dp) and square inner corners. The inner radius is inherited from wght 200 (grade leaves it unchanged; wght 200 GRAD 0 also has 24.62 u). — [check_box_outline_blank wght200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/check_box_outline_blank/wght200/20px.svg)
- [P-measured] Terminals: Outlined `remove` and `add` at the target are plain rectangles with square ends, as at the default. — [add wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/add/wght200grad200/20px.svg)
- [P-measured] Per-glyph exception: `crop_square` at the target is 70 u (1.46 dp) with outer radius 94.62 u and outer box 128..832. — [crop_square wght200grad200 20px](https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/crop_square/wght200grad200/20px.svg)
- [P-doc] Google frames GRAD 200 as the "high emphasis" end of grade, for highlighting a symbol. — [Material Symbols guide](https://developers.google.com/fonts/docs/material_symbols)

### Inferences
- Rendered at 20 CSS px the stroke is about 1.2 px, so it will anti-alias on 1x displays; at 2x it is about 2.4 device px. If the same axis values are pinned but the glyph is drawn at 24 px, the stroke is 58 / 960 x 24 = 1.45 px.
- The stroke-to-gap economy differs from the default: stroke is 6.0% of the em rather than 8.3%, so the design can carry finer interior gaps than a default icon scaled to the same size, although the glyph occupies a smaller share of its box.
- The setting is an unusual pairing (light weight, maximum emphasis grade). In bar thickness it is equivalent to about wght 330 at GRAD 0, but it keeps wght 200's softened inner corners and gains a wider footprint than wght 200 alone (bar 480 u versus 416 u at opsz 20).
- An icon drawn by hand to match this setting on a 20 px grid would use a stroke of about 1.2 px, flat ends, outer corner radius about 1.7 px, inner corner radius about 0.5 px, and keep the artwork within roughly the central 13.5 to 15.5 px.

### Gaps
- "Level of detail" at this setting is characterised only through stroke, radius and footprint of geometric glyphs; no pictographic icon was traced to see whether details are dropped or simplified at opsz 20.
- No Google source describes this specific combination; everything in this section is measurement plus arithmetic.
