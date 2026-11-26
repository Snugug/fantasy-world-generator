# Material Symbols / Material Icons: construction grid and geometry

Research date: 2026-11-25. Sources and how each was read:

- **M3 Designing** = Material Design 3, "Icons > Designing icons", https://m3.material.io/styles/icons/designing-icons (primary; undated living page; read in a real browser on 2026-11-25 because the page is JavaScript-rendered; figure captions and image alt text were captured too).
- **M3 Applying** = Material Design 3, "Icons > Applying icons", https://m3.material.io/styles/icons/applying-icons (primary; undated; read the same way).
- **M2 System icons** = Material Design 2, "System icons", https://m2.material.io/design/iconography/system-icons.html (primary; undated, M2 era 2018-2021; read the same way). This is the "older Material Icons (24 dp) guidance".
- **M1 Icons** = Material Design 1, "Style > Icons", https://m1.material.io/style/icons.html (primary, 2014-2017 era; read only through an automated page summariser, so wording is lower confidence than the three above).
- **Blog 2022** = "Introducing Material Symbols", Sarah Daily (Contributor for Google Fonts), dated Apr 19, 2022, https://m3.material.io/blog/introducing-symbols (primary; read in a browser).
- **Dev guide** = Google Fonts "Material Symbols guide", https://developers.google.com/fonts/docs/material_symbols (primary; undated; read through an automated summariser).
- **README** = google/material-design-icons README, https://raw.githubusercontent.com/google/material-design-icons/master/README.md (primary; undated; read through an automated summariser).
- **note.com summary** = "Material Design 3 Key Points Summary #10 Icons", パジェロ / COMPASS, 2023-03-17, https://note.com/pajero/n/n3919a2455552?hl=en (SECONDARY; used only as corroboration).

Quotes marked with quotation marks are verbatim from the rendered page text. Figure captions are identified as such.

## What is the icon canvas size and the live area/padding at each optical size (20, 24, 40, 48)?

### Takeaway
Google publishes an explicit canvas / live area / padding only for 24 dp (24 canvas, 20 live area, 2 padding per side) and, in the older M2 guidance, for the 20 dp dense grid (20 canvas, 16 live area, 2 padding). For 40 dp and 48 dp, M3 says the sizes exist and what they are for, but gives no live area or padding numbers.

### Cited Findings
- 24 dp is the baseline: "Standard icons are displayed as 24dp x 24dp. For pixel-perfect accuracy, create icons for viewing at 100% scale." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Other sizes: "Icons support additional sizes: 20dp, 40dp, and 48dp, with 20dp primarily for desktop, dense layouts, and small scale visuals, and 40dp and 48dp optimized for display or headline type, plus larger screen sizes." Caption: "Supported icon sizes: 20dp, 24dp, 40dp, and 48dp". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- 24 dp live area and padding: "Icon content is limited to the 20dp x 20dp live area, with 2dp of padding around the perimeter" and "2dp of padding surrounds the live area". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); identical wording in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Definitions: the live area "is the region of an image that is unlikely to be hidden from view"; the trim area is "the complete size of a graphic". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Padding may be used, trim may not be crossed: "If additional visual weight is needed, content may extend into the padding between the live area and the trim area ... No parts of the icon should extend outside of the trim area." M3 labels the first a "Caution" and the second a "Don't". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); same text in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- 20 dp dense grid (M2 only): "On desktop, when the mouse and keyboard are the primary input methods, measurements may be scaled down to 20dp." "Dense live area: Icon content is limited to the 16dp x 16dp live area, with 2dp of padding around the perimeter." "Dense padding: 2dp of padding surrounds the live area." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- M3 does not repeat the 16 dp dense live area. Its designing page shows only the 24 dp grid; 20 dp appears as an optical size, not as a separate drawing grid. — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Touch target (separate from the icon canvas): "Symbols of 24dp should have a target size of 48dp by default." "A 20dp size symbol can use a target size of 40dp." — [M3 Applying](https://m3.material.io/styles/icons/applying-icons). M2 wording: "Icons of 24dp can use a touch target of 48dp" and "Dense icons of 20dp can use a touch target of 40dp." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- The optical size axis is continuous, not four fixed steps: "Optical sizes range from 20dp to 48dp." Caption: "Four optical sizes, 20dp, 24dp, 40dp, 48dp". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons). README gives the axis as 20 to 48 px with default 24. — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- Usage guidance for sizes: "Use 20dp optical size value for dense layouts on desktop"; "Use larger size 40dp–48dp symbols when primary actions need to be highlighted". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- M1 reported a 24 dp canvas with a 20 dp x 20 dp live area, and a dense 16 dp x 16 dp live area. The automated summary of that page reported "4dp of padding" for the standard grid. — [M1 Icons](https://m1.material.io/style/icons.html). This conflicts with the 2 dp figure in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html) and [M3 Designing](https://m3.material.io/styles/icons/designing-icons), and is arithmetically inconsistent with a 24 dp canvas (20 + 4 + 4 = 28); I could not open the M1 page directly to check the wording.

### Inferences
- Summary table of what is actually published:

  | Size | Canvas | Live area | Padding per side | Stated in |
  |---|---|---|---|---|
  | 20 dp | 20 x 20 | 16 x 16 | 2 | M2 only (dense grid) |
  | 24 dp | 24 x 24 | 20 x 20 | 2 | M2 and M3 |
  | 40 dp | 40 x 40 | not published | not published | — |
  | 48 dp | 48 x 48 | not published | not published | — |

- The padding is a constant 2 dp at 20 and 24, not a constant fraction (2/24 = 8.3%, 2/20 = 10%). So the 40 and 48 dp live areas cannot be safely derived by either rule. Proportional scaling from 24 would give about 33.3 dp live area at 40 and 40 dp live area (4 dp padding) at 48; this is my arithmetic, not a Google statement.
- The M1 "4dp" padding is most likely either a summariser error or an M1 typo; treat 2 dp as the rule.

### Gaps
- No Google document found that states live area, padding or keyline dimensions for the 40 dp and 48 dp optical sizes.
- M3 does not say whether the 20 dp optical size still uses the M2 16 dp live area.
- The M3 page links a "24dp keyline template" (ZIP, Adobe Illustrator, Apache 2.0); I did not download or inspect it, so any extra guides in that file are unreported. No official Figma grid template was confirmed (the 2022 blog mentions only a Figma plugin for inserting symbols).

## What are the keyline shapes (square, circle, vertical and horizontal rectangle) and their exact dimensions?

### Takeaway
Four keyline shapes on the 24 dp grid, unchanged between M2 and M3: square 18 x 18, circle 20 diameter, vertical rectangle 16 wide x 20 high, horizontal rectangle 20 wide x 16 high.

### Cited Findings
- "Square height and width, 18dp"; "Circle diameter, 20dp"; "Vertical rectangle height, 20dp, and width, 16dp"; "Horizontal rectangle height, 16dp, and width, 20dp" (figure captions). — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Same numbers in M2: "Square Height: 18dp Width: 18dp", "Circle Diameter: 20dp", "Vertical Rectangle Height: 20dp Width: 16dp", "Horizontal Rectangle Height: 16dp Width: 20dp". — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Purpose: "The icon grid establishes clear rules for the consistent, but flexible, positioning of graphic elements. Keyline shapes are the foundation of the grid. By using these core shapes as guidelines, you can maintain consistent visual proportions across system icons." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- M2 adds that keylines also exist for lines: "Specific keylines are present for certain shapes: circle, square, rectangle, orthogonals, and diagonals. These basic shapes help unify Google system icons and regulate their placement on the icon grid." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Example icons per keyline (from image alt text): M3 uses add chart on the square, globe on the circle, document on the vertical rectangle, envelope on the horizontal rectangle. — [M3 Designing](https://m3.material.io/styles/icons/designing-icons). M2 uses clipboard as the square example and camera as the horizontal rectangle example. — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- The M1 system icon keylines were reported with the same four dimensions (18 square, 20 circle, 20 x 16, 16 x 20). — [M1 Icons](https://m1.material.io/style/icons.html) (via summariser)
- Do not confuse with product (launcher) icon keylines from M1, drawn on a 192 dp working grid for a 48 dp icon: square 152 x 152, circle 176 diameter, vertical rectangle 176 high x 128 wide, horizontal rectangle 128 high x 176 wide. — [M1 Icons](https://m1.material.io/style/icons.html) (via summariser)

### Inferences
- Position on the 24 dp canvas, derived by centring (not stated in text, but shown in the grid figures): the circle and the long sides of both rectangles touch the 20 dp live area (2 dp from the canvas edge); the square sits 3 dp from each canvas edge (1 dp inside the live area); the short sides of the rectangles sit 4 dp from the canvas edge.
- The square is smaller than the circle (18 vs 20) as an optical balance device: a square of the same width as a circle looks larger. Google does not state this rationale in the pages read; it is standard icon-grid practice.

### Gaps
- The exact positions of the "orthogonals and diagonals" keylines are shown only in the grid image; no numeric description found.
- No keyline dimensions published for the 20, 40 or 48 dp sizes.

## What stroke width is standard at 24 dp, and how does it change by weight (100 to 700) and by optical size?

### Takeaway
2 dp is the standard stroke at 24 dp, and M3 equates it with weight 400. Google publishes the direction of change (weight 100 thin to 700 bold; optical size keeps the stroke from getting too heavy as the icon grows) but no table of stroke widths per weight or per optical size.

### Cited Findings
- "The recommended stroke weight for icons is 2dp or the regular weight (400), which includes curves, angles, and both interior and exterior strokes. Material Symbols can provide a range of weights between thin (100) and bold (700)." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- M2 equivalent: "System icons use a consistent stroke width of 2dp, including curves, angles, and both interior and exterior strokes." And for the outlined theme: "To maintain legibility, the recommended stroke weight is 2dp for most icons." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- M1 equivalent (reported): "Maintain a 2dp width for all stroke instances, including curves, angles, and both interior and exterior strokes." — [M1 Icons](https://m1.material.io/style/icons.html) (via summariser)
- Caption: "2dp outlined icons remain readable across sizes and applications". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Permitted exception, 1.5 dp: "If an icon requires complex details, subtle adjustments can be made to improve its legibility. These adjustments are referred to as optical corrections." Captions: "The paperclip icon uses 1.5dp of the possible 2dp stroke area to fit multiple curves within the 24dp x 24dp icon space"; "The ramen bowl icon uses 1.5dp stroke and 2dp stroke together within the 24 x 24dp icon space". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons). M2 has the paperclip example plus "This icon uses a 1.5dp stroke to show waves within the 24 x 24dp icon space." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Weight axis: "Weight defines the symbol's stroke weight, with a range of weights between thin (100) and bold (700). Weight can also affect the overall size of the symbol." — [M3 Applying](https://m3.material.io/styles/icons/applying-icons); same sentence in the [Dev guide](https://developers.google.com/fonts/docs/material_symbols). README: 100 (Thin) to 700 (Bold), 400 Regular. — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md)
- Weight limits at 24 dp: "Don't use the lightest weight for standard-size (24dp) icons. The minimum weight for this size should be 200." and "Be careful using excessive weight for standard 24dp symbols" (Caution). Also "Apply weights consistently" / "Don't mix different weights". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Grade axis: "Weight and grade affect a symbol's thickness. Adjustments to grade are more granular than adjustments to weight and have a smaller impact on the size of the symbol." Default grade 0 for a dark icon on light, -25 for a light icon on dark; positive grade for emphasis such as an active state. — [M3 Applying](https://m3.material.io/styles/icons/applying-icons); same in [Blog 2022](https://m3.material.io/blog/introducing-symbols)
- Grade range conflict: README gives -50 to 200 (default 0) — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md); the Dev guide names -25 (low emphasis) and 200 (high emphasis) as the examples, while its sample request uses -50..200 — [Dev guide](https://developers.google.com/fonts/docs/material_symbols).
- Optical size: "For the image to look the same at different sizes, the stroke weight (thickness) changes as the icon size scales. Optical size offers a way to automatically adjust the stroke weight when you increase or decrease the symbol size." — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- "Traditionally, icons are resized from a 24dp source vector, resulting in a large scaled icon that's too heavy compared to the original. With the optical size axis, you can maintain the stroke weight (thickness) as the icon size grows." — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- "The optical size axis makes it possible for the stroke weight to automatically adjust when you increase or decrease the symbol size so that it always looks 'optically correct.'" — [Blog 2022](https://m3.material.io/blog/introducing-symbols)
- Default optical size conflict: README says default 24 — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md); the Dev guide indicates the Google Fonts default is 48 while the static fallback uses 24 — [Dev guide](https://developers.google.com/fonts/docs/material_symbols).
- Fill axis: 0 to 1, 1 completely filled. — [M3 Applying](https://m3.material.io/styles/icons/applying-icons). (README expresses it as 0 to 100. — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md))
- M2 on stroke placement for custom outlined icons: "In most cases, the stroke is best aligned with the inside of a shape." "Aligning the stroke to the shape interior produces a legible icon with a consistent stroke weight." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html). M3 does not repeat this.
- Secondary corroboration that 400 = 2 dp at 24 dp and that 100 and 700 should be avoided at 24 dp. — [note.com summary](https://note.com/pajero/n/n3919a2455552?hl=en) (secondary, 2023-03-17)

### Inferences
- "Maintain the stroke weight as the icon grows" implies the stroke is closer to constant in absolute dp than proportional to size, so at 48 dp optical size the weight-400 stroke is proportionally thinner than 2/24 of the canvas. A third-party pull request (found in search results only, not opened) observed that the 48 px optical size SVGs have visibly thinner strokes than 24 px ones, which is consistent. No exact figure is published.
- Because weight "can also affect the overall size of the symbol" while grade has "a smaller impact on the size", heavier weights grow outward as well as inward; grade is the axis to use when the footprint must stay put.

### Gaps
- No Google source gives stroke width in dp/px for weights 100, 200, 300, 500, 600, 700, nor for weight 400 at optical sizes 20, 40 and 48. These would have to be measured from the published SVGs or font masters; I did not measure them.
- I could not search the google/material-design-icons issue tracker (no GitHub CLI available here), so issue threads describing the grid or stroke masters are not covered.

## What corner radius is used for outer corners and inner corners in the Outlined style? What stroke terminals (squared, rounded)?

### Takeaway
Outlined: 2 dp radius on exterior corners, square (0 dp) interior corners, no rounding on any shape 2 dp wide or less, and squared stroke terminals. Rounded rounds both exterior and interior corners; Sharp uses 0 dp everywhere.

### Cited Findings
- "Corner radii are 2dp by default. For the outlined style symbols, interior corners are square, not rounded. For shapes 2dp wide or less, stroke corners shouldn't be rounded." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- "For the rounded style symbols, both exterior and interior corner radii are rounded and for the sharp style symbols, both exterior and interior corners radii reduce from 2dp to 0dp." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Captions: "Exterior corners with 2dp corner radii"; "Interior corners shouldn't be rounded". Image alt text: "Credit card symbol placed on grid with 2dp rounded exterior corners highlighted" and "... with 2dp linear interior corners highlighted". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- M2 baseline (pre-Symbols, filled style): "Corner radiuses are 2dp by default. Interior corners should be square, not rounded. For shapes 2dp wide or less, stroke corners shouldn't be rounded." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Corner cautions: "Overly round corners reduces the symbol's legibility" (Caution); "Don't use inconsistent corner radii" (Don't). — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Terminals: "Use consistent stroke weights and squared stroke terminals" / "Don't use inconsistent stroke weights or rounded stroke terminals". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); same in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Arrowheads: the stroke-terminal figure's alt text is "Arrow symbol placed on a grid with arrowhead terminals trimmed to 45 degrees highlighted". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); same figure in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Counter stroke: the counter-stroke figure's alt text is "Add circle symbol placed on grid with linear 2dp inner stroke highlighted" (M2: "Plus icon placed on a grid with linear 2 dp inner stroke highlighted"). — [M3 Designing](https://m3.material.io/styles/icons/designing-icons), [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Anatomy terms: M3 lists "Corner, Stroke terminal, Counter stroke, Stroke, Counter area, Bounding area"; M2 numbers them "1. Stroke terminal 2. Corner 3. Counter area 4. Stroke 5. Counter stroke 6. Bounding area". Neither page defines the terms in prose. — [M3 Designing](https://m3.material.io/styles/icons/designing-icons), [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- M2 guidance for custom themed sets (not carried into M3): "The recommended corner radius values are between 0dp and 4dp." "If the stroke is 2dp or less, the corner radius must be 1dp." "Adjust the icon's interior corners and counter area to match the corner radius." Caution: "Don't round interior corners if it reduces the icon's legibility." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Style descriptions: "Sharp symbols display corners with straight edges, for a crisp style that remains legible even at smaller scales"; "Rounded symbols use a corner radius that pairs well with brands that use heavier typography, curved logos, or circular elements"; caption "The 0dp corner radius of the sharp icon set". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons); [Blog 2022](https://m3.material.io/blog/introducing-symbols)

### Inferences
- A "counter stroke" is a stroke drawn inside a filled or enclosed shape (the plus inside "add circle"); the rule the figures illustrate is that it is also 2 dp and straight-ended ("linear"). This reading comes from the figure alt text, not from a prose definition.
- In Outlined, a 2 dp stroke with a 2 dp exterior radius and a square interior corner means the inside of a rounded-rectangle outline is a sharp right angle: the inner radius is exactly outer radius minus stroke = 0.
- The M2 rule "if the stroke is 2dp or less, the corner radius must be 1dp" sits in the theming section about customising radius and reads as a constraint on stroke-end rounding in custom sets; it appears to conflict with "for shapes 2dp wide or less, stroke corners shouldn't be rounded" in the baseline metrics on the same page. The baseline/Outlined rule is the latter.

### Gaps
- M3 gives no number for the Rounded style's interior or exterior radius (only "rounded"), nor for Rounded terminals.
- No statement on how corner radius changes with weight or optical size (e.g. whether the 2 dp radius scales at 48 dp).
- No prose definition of stroke terminal or counter stroke, and no stated rule for diagonal stroke ends other than the 45 degree arrowhead figure.

## What are the rules on pixel-grid alignment, on-pixel coordinates, consistent optical balance, and complexity limits?

### Takeaway
Draw at 100% on the 24 dp grid and place artwork on integer X/Y coordinates; use the keyline shapes for consistent proportion; when detail will not fit, apply "optical corrections" (down to a 1.5 dp stroke) without distorting the base geometry. There is no numeric complexity limit.

### Cited Findings
- "Standard icons are displayed as 24dp x 24dp. For pixel-perfect accuracy, create icons for viewing at 100% scale." Figures show "24dp grid at 100% scale" and "24dp grid at 1000% scale". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- "Position icons 'on pixel' within the icon grid" / "Don't place the icon on a coordinate that isn't 'on pixel'". Alt text: "Icon grid including a folder icon aligning to the grid. X and Y placement coordinates are shown using integers" versus "... misaligned to the grid with X and Y placement coordinates shown using decimals". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- M2 states the rule in prose under "Clarity (Pixel perfection)": "To avoid distorting an icon, position icons 'on pixel' by making the X and Y coordinates into integers, without decimals." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- M1 also reported a rule against unequal width and height ("Don't distort the icon by having unequal width and height values"). — [M1 Icons](https://m1.material.io/style/icons.html) (via summariser)
- Material Symbols were redrawn for crispness: "all the Symbols have been newly drawn to be pixel-crisp and modernized." — [Blog 2022](https://m3.material.io/blog/introducing-symbols)
- Pixel alignment by optical size: "only the 20 and 24 px versions are designed with perfect pixel-grid alignment." — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md) (quote as returned by the summariser)
- Proportion: keyline shapes let you "maintain consistent visual proportions across system icons". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- M2 on overall look: "Icon shapes are bold and geometric. They have a symmetrical and consistent look, ensuring readability and clarity, even at small sizes." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Optical corrections: "Any optical correction should use the geometric forms on which all other icons are based, without skewing or distorting those shapes." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Complexity: "Simplify icons for greater clarity and legibility" / "Don't be overly literal. Avoid complex icons." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons). "Each icon is reduced to its minimal form, expressing essential characteristics." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Small sizes: symbols that are "Complex icons, which are highly detailed or have multiple parts" or "Icons with a key action" "should have an accompanying text label below 20dp". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Pairing with text: "Use the same size for your Material Symbols and text"; "Use the same optical weight for your symbol and text"; "Shift down the baseline of symbols to approximately 11.5% of the text size". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Some outlined symbols stay filled: "For optimal legibility and recognition, some symbols should remain filled, such as full body human icons or proprietary icons". — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)

### Inferences
- With a 2 dp stroke, integer coordinates and a 24 dp grid, every stroke edge lands on a whole dp, which is what makes the icon crisp at 1x. The 1.5 dp exception necessarily puts at least one edge on a half dp.
- The README statement means 40 and 48 dp renderings are interpolated/designed without a guarantee of whole-pixel edges; if crispness matters most, use 20 or 24.

### Gaps
- No published limit on number of strokes, minimum gap between strokes, or minimum counter size. The only quantitative complexity relief is the 1.5 dp stroke.
- "Optical balance" is not a term Google uses on these pages; the nearest published concepts are the differently sized keyline shapes, "optical corrections", and allowing content into the padding "if additional visual weight is needed".

## What do Google's own guidelines say about dos and don'ts (no perspective, no leaning, consistent stroke, simplified metaphors)?

### Takeaway
The list is short and stable from M1 to M3: simple not literal, graphic and bold not delicate, geometric not organic, one consistent style, consistent stroke with squared terminals, consistent corner radii, on-pixel placement, stay inside the trim area, front-facing with no tilt, rotation or dimensionality.

### Cited Findings
All of the following are verbatim Do / Don't / Caution pairs.

- Do "Simplify icons for greater clarity and legibility" / Don't "Don't be overly literal. Avoid complex icons." — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); same in [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Do "Make icons graphic and bold" / Don't "Don't use delicate or loose organic shapes". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons). M2 splits this in two: "Make icons graphic and bold." / "Don't use delicate, thin stroke weights."; and "Use geometric, consistent shapes." / "Don't use gestural or loose organic shapes." — [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- Do "Use and maintain a consistent visual style throughout one icon set" / Don't "Avoid mixing styles for one icon set". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons) (new in M3)
- Do "Icon content is limited to the 20dp-x-20dp live area, with 2dp of padding around the perimeter" / Caution "If additional visual weight is needed, content may extend into the padding between the live area and the trim area" / Don't "No parts of the icon should extend outside of the trim area". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Do "Position icons 'on pixel' within the icon grid" / Don't "Don't place the icon on a coordinate that isn't 'on pixel'". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Caution "Overly round corners reduces the symbol's legibility" / Don't "Don't use inconsistent corner radii". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- "Use consistent stroke weights and squared stroke terminals" / "Don't use inconsistent stroke weights or rounded stroke terminals". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Do "Make icons face forward" / Don't "Don't tilt, rotate, or make icons appear dimensional". Illustrated by "Building icon using flat shapes" versus "Building icon in isometric perspective" (M2: "using 3D shapes"). — [M3 Designing](https://m3.material.io/styles/icons/designing-icons); [M2 System icons](https://m2.material.io/design/iconography/system-icons.html)
- M1 phrasing of the same rule (reported): "Do make icons appear front-facing and sturdy." / "Don't tilt, rotate, or make icons appear dimensional." — [M1 Icons](https://m1.material.io/style/icons.html) (via summariser)
- Design intent: icons are "designed to be simple, modern, friendly, and sometimes quirky", and "each icon must strictly adhere to guidance while still expressing essential characteristics". — [M3 Designing](https://m3.material.io/styles/icons/designing-icons)
- Application dos and don'ts: do not use weight 100 at 24 dp (minimum 200); "Apply weights consistently" / "Don't mix different weights"; match symbol size and optical weight to adjacent text. — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Metaphor and localisation: "Use labels when icons and symbols are more abstract"; "Translate icons for local markets. For example, different locales may prefer a cart, bag, or basket for checkout experiences."; "Icon meaning should always be unambiguous and accessible for all users." — [M3 Applying](https://m3.material.io/styles/icons/applying-icons)
- Material Icons versus Material Symbols as products: Symbols were introduced April 2022, are variable fonts in three styles (Outlined, Rounded, Sharp) with fill as an axis rather than a separate font; Material Icons is the classic set in five styles (Outlined, Filled, Rounded, Sharp, Two tone), has no variable axes, and is no longer updated. — [README](https://raw.githubusercontent.com/google/material-design-icons/master/README.md); launch date and "three styles ... based on the latest version of Material Icons" confirmed by [Blog 2022](https://m3.material.io/blog/introducing-symbols)

### Inferences
- What changed from M2 (Material Icons) to M3 (Material Symbols) in the drawing rules is small: the grid, live area, keylines, 2 dp stroke, 2 dp exterior radius, square interior corners, squared terminals and 1.5 dp correction are all carried over verbatim. The additions are (a) 2 dp is tied to weight 400 on a 100 to 700 axis, (b) optical sizes 20/24/40/48 replace "scale the 24 dp vector", (c) corner behaviour is spelled out per style (Outlined / Rounded / Sharp), (d) a "one consistent style per set" rule. The removals are the M2 dense-grid 16 dp live area, the stroke inside/centre/outside alignment guidance, the 0 to 4 dp custom radius range, and two-tone icons.
- No page uses the word "leaning" or "perspective" as a rule; the published wording is "Don't tilt, rotate, or make icons appear dimensional", with an isometric building as the counter-example.

### Gaps
- No Google guidance found on metaphor selection beyond "simplify", "don't be overly literal" and the localisation notes.
- The M1 page could not be read directly, so M1 quotes above rest on an automated summary and should be re-verified before being quoted as exact.
