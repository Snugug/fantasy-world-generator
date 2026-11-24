# How much real railway lines change heading at map scale (km to hundreds of km)

Evidence labels used throughout:
- **[page-read]**: I read the passage in the source itself (full page or full-text scan).
- **[snippet]**: taken from a search-result summary or a garbled OCR table. Not confirmed against the original layout.
- **[computed]**: my own arithmetic from the cited figures. Formulas are shown.

Key conversion **[computed]**: heading change per km on a continuous curve of radius R metres = 1000 / R radians = **57,296 / R degrees per km**. US "degree of curve" D (chord definition, per 100 ft) gives R ≈ 5,730 / D ft (Wellington, below), so a D° curve turns about D × 32.8 degrees per km.

Main source: A. M. Wellington, *The Economic Theory of the Location of Railways* (1893 edition, archive.org full text `economictheoryof00welluoft`), Chapter VIII, "Curvature: Amount of", Tables 101–104. The tables were computed from the US Census statistics of 1880. Abbreviated below as "Wellington 1893". URL: https://archive.org/details/economictheoryof00welluoft (full text at https://archive.org/download/economictheoryof00welluoft/economictheoryof00welluoft_djvu.txt)

---

## Q1. Sinuosity / detour index of real lines (route km vs straight-line km), by terrain and line class

### Takeaway
On whole networks, rail detour index (route length divided by great-circle distance) typically falls in the 1.1–1.5 band, with no clear drop as distance grows. Individual mountain sections are very different: a spiral climb can stretch a 5–6.5 km straight-line gap into about 18 km (index about 3), and Big Hill was re-routed from 13 km to 18.5 km. Flat desert main lines run close to 1.0 over hundreds of km.

### Cited Findings
- Heinold & Makowski, "Driving the Extra Mile" (*Networks and Spatial Economics*, 2026) define circuity (detour index) as transport distance divided by great-circle distance, measured across Europe. Road circuity falls as distance grows, but they found **no such relationship for rail**. Peripheral countries (Italy, Greece) show higher circuity, and road and rail circuity are positively correlated. **[snippet]**: the paywall blocked the full text and I could not read a Europe-wide rail mean. — [Springer](https://link.springer.com/article/10.1007/s11067-026-09729-y); [ESM appendix PDF](https://media.springernature.com/original/springer-static/esm/art%3A10.1007%2Fs11067-026-09729-y/MediaObjects/11067_2026_9729_MOESM1_ESM.pdf)
- A review cited in search results gives typical detour-index values of **1.1–1.5**, with values above 2 meaning poor performance (all networks, not rail only). **[snippet]** — [Network length (transport), Wikipedia](https://Www.Wikipedia.org/wiki/Network_length_(transport)) (as surfaced by search; the exact attribution was not checked)
- For the French railway system, the network's detour profile decreases strongly at large distances. **[snippet]** — [arXiv 1902.06063, "Efficiency and shrinking in evolving networks"](https://arxiv.org/pdf/1902.06063)
- **Albula (metre gauge, comparison only):** Bergün–Preda is about 6.5 km apart as the crow flies (the article's Construction section says 5 km). The line was lengthened by 12 km to limit gradients, and it climbs 417 m through three spiral tunnels between them. The whole Thusis–St. Moritz line is 61.67 km. **[page-read]** — [Albula Railway, Wikipedia](https://en.wikipedia.org/wiki/Albula_Railway)
- **Big Hill / Spiral Tunnels (CPR, standard gauge):** the original 1884 temporary line over Big Hill was 8 mi (13 km), on about 4.5% grades. The 1909 Field–Wapta Lake route with the spirals is 11.5 mi (18.5 km), with a 2.2% ruling grade. **[page-read]** — [Spiral Tunnels, Wikipedia](https://en.wikipedia.org/wiki/Spiral_Tunnels)
- **Gotthard (standard gauge):** Airolo–Biasca falls 849 m over about 46 km of route (kilometre posts 86.2 to 131.8). The ramps use seven spirals, the maximum grade is 27‰, and Immensee–Chiasso is 216 km (marked "citation needed"). **[page-read]**, partial article — [Gotthard railway, Wikipedia](https://en.wikipedia.org/wiki/Gotthard_railway)
- **Trans-Australian Railway:** 1,691–1,692.6 km long in total, including a single dead-straight run of **478.193 km (297.135 mi)** across the Nullarbor, between Ooldea/Watson and Loongana/Nurina. **[page-read]** — [Trans-Australian Railway, Wikipedia](https://en.wikipedia.org/wiki/Trans-Australian_Railway)

### Inferences
- **[computed]** Albula Bergün–Preda section sinuosity ≈ (6.5 + 12) / 6.5 ≈ **2.8**, or about 3.4 if the 5 km figure is used. This is the extreme case of a spiral climb, on metre gauge.
- **[computed]** Big Hill re-alignment: the spiral route is 18.5 / 13 = **1.42×** the older, steeper route over the same ground. The true crow-flies sinuosity is higher still, since the 13 km line was not straight either.
- **[computed]** On the Nullarbor, 478 km of the 1,692 km line (**28%**) is a single straight. For desert or plain main lines, the sinuosity of long stretches is essentially 1.00.
- A reasonable tiered target for a generator, synthesised from the above: plains main line 1.02–1.10 over long distances; rolling or hilly 1.1–1.3; mountain crossings 1.3–1.5 over a whole pass section; and short spiral or loop sections locally 2–3. Only the extreme ends are directly sourced. The middle bands are inference, consistent with the 1.1–1.5 network-wide band.

### Gaps
- I could not get a published table of route km vs crow-flies km for named 19th-century main lines (e.g. London–Birmingham, Semmering, Gotthard Erstfeld–Biasca). I did not compute crow-flies distances because I had no verified coordinates in hand.
- Heinold & Makowski's actual rail circuity numbers are paywalled, and the appendix PDF would not extract in this environment.
- I found no OpenStreetMap-based study of rail sinuosity broken down by terrain.

---

## Q2. Tightest large-scale direction changes on main lines (horseshoes, loops, spirals)

### Takeaway
The tightest famous standard-gauge features turn **220°–360° within about 0.7–1.2 km**, on radii of roughly 185–190 m. That is about **250–313° of heading change per km** at the local scale, and it is the ceiling for "believable" 1-km turning on a steam-era main line. Paired spirals (Kicking Horse, Gotthard Wassen and Biaschina) stack about 500° or more of cumulative turning within a few km of route.

### Cited Findings
- **Horseshoe Curve (PRR, Pennsylvania, 1854):** total turn **220°**. Length 2,375 ft (**724 m**; the article lead says 700 m). Curvature **9°15′** (per 100 ft). Grade 1.45% (PRR) or 1.34% (NS), on a 1.85% approach from Altoona to Gallitzin. About 1,300 ft (400 m) across at its widest. **[page-read]** — [Horseshoe Curve, Wikipedia](https://en.wikipedia.org/wiki/Horseshoe_Curve_(Pennsylvania))
- **Tehachapi Loop (Southern Pacific, 1876):** a full circle, loop length 3,779 ft (**1.15 km**), diameter 1,210 ft (370 m), so radius about 185 m. Rises 77 ft at 2%. **[page-read]** — [Tehachapi Loop, Wikipedia](https://en.wikipedia.org/wiki/Tehachapi_Loop)
- **Spiral Tunnels (CPR, 1909):** the Upper tunnel is **992 m** (3,250 ft) and the Lower is **891 m** (2,920 ft). Each is driven as a "three-quarter circle" into the valley wall and drops about 15 m. **[page-read]** — [Spiral Tunnels, Wikipedia](https://en.wikipedia.org/wiki/Spiral_Tunnels). The upper tunnel turns about **288°** (some sources give 291°) and the lower about **217°** (some give 226°). Parks Canada confirms the layout but gives no degrees. **[snippet]** — [Parks Canada](https://parks.canada.ca/pn-np/bc/yoho/culture/kickinghorse/visit/spirale-spiral); [UvA model-railway page](https://staff.science.uva.nl/c.u.grelck/railway/html/kicking_horse_pass.html)
- **Gotthard ramps:** seven spirals in all. Named spiral tunnels: Pfaffensprung 1,476 m and the Wattingen curved tunnel 1,084 m (Leggistein, listed as "curved", 1,090 m), forming the Wassen double loop around 928 m elevation. Freggio 1,568 m and Prato 1,560 m (the Piottino loops, losing about 200 m between Rodi-Fiesso and Faido). Pianotondo 1,508 m and Travi 1,547 m (the Biaschina loops down to Giornico). **[page-read]**, partial article; curve radii were not in the parts I read — [Gotthard railway, Wikipedia](https://en.wikipedia.org/wiki/Gotthard_railway)
- **Albula (metre gauge, comparison):** three spirals between Bergün and Preda, and a 100 m radius curve into the Landwasser Viaduct tunnel. **[page-read]** — [Albula Railway, Wikipedia](https://en.wikipedia.org/wiki/Albula_Railway)
- **Narrow-gauge extreme (comparison only):** on the 11.2 miles of the "High Line" from Denver toward Leadville (Wellington's Fig. 229, Colorado narrow gauge), there are **127 curves, or 11.3 curves per mile**. The listed curves run up to 24–25° (radius about 230 ft, or 70 m). **[page-read]**, but the curve-count table is OCR-garbled — Wellington 1893, §946, p. ~697.

### Inferences
- **[computed]** Horseshoe Curve: 220° / 0.724 km = **304°/km**. Check: R = 5,730 / 9.25 ≈ 619 ft ≈ 189 m, so 57,296 / 189 = 303°/km. Consistent.
- **[computed]** Tehachapi: 360° / 1.15 km = **313°/km**. Check: 57,296 / 185 m = 310°/km.
- **[computed]** Spiral Tunnels: upper 288–291° / 0.992 km ≈ **290°/km**; lower 217–226° / 0.891 km ≈ **244–254°/km**. The two loops together give about 505–517° of cumulative turning within the 18.5 km Field–Wapta route, and the tunnels themselves account for only about 1.9 km of it.
- **[computed]** For a generator, a believable maximum over **1 km** is about **300° of cumulative turning** on standard-gauge mountain lines, and only at a deliberate loop or horseshoe. Over **5 km**, a double loop (Wassen, Kicking Horse) gives about **500–720° cumulative**, but **net heading change** (start bearing vs end bearing) is usually under about 180°, because loops return the line to its general valley direction. Over **15 km**, cumulative turning on the heaviest mountain lines can reach roughly 15 × 260 ≈ 3,900° at the extreme (from the 420°/mi figure in Q3), but these are sinuous Rocky Mountain lines of the 1870s, often narrow gauge. Net heading over 15 km is bounded by where the line is going, typically under 90° on main lines outside loops.
- Distinguish **cumulative absolute curvature** (what Wellington and the US Census report: the sum of central angles, regardless of direction) from **net heading change** (what a map viewer sees). Reverse curves in valleys add to the first but cancel in the second.

### Gaps
- I found no sourced radius for the Gotthard spirals (often quoted as about 300 m, but I did not confirm it) and no turning angles for each Gotthard spiral.
- I found no sourced net-heading-over-15-km statistic for any real line. The 5 km and 15 km figures above are computed bounds, not measured distributions.

---

## Q3. Converting minimum radii to heading change, vs what lines actually do (curvature statistics)

### Takeaway
A continuous minimum-radius curve gives a theoretical ceiling (300 m means 191°/km; 1,000 m means 57°/km), but real 1880 US lines averaged only **about 13–35° of total curvature per km**. They were **17–36% curved by length**, with about **0.8–1.9 curves per mile** averaging about **27–30° of central angle each**, and long tangents between curves. Even very crooked eastern lines (Lehigh Valley, 100°/mi) are about 62°/km. Mountain lines in the Rockies reached several hundred degrees per mile.

### Cited Findings
- **Definition:** the US "degree of curve" is the central angle subtended by a 100 ft chord. The radius of a 1° curve is 5,729.65 ft, taken as 5,730 ft, and R ≈ 5,730 / D. **[page-read]** — Wellington 1893, §261, p. 258–266
- **Regional summaries from the 1880 Census, as computed by Wellington** (columns: miles of road, curves per mile, % of length curved, degrees of curvature per mile). **[page-read]**, OCR text with the column order checked against the table headers:
  - North Central States (Ohio, Indiana, Michigan, Illinois, Iowa, etc.; prairie): **8,558.8 mi; 0.78 curves/mi; 16.9% curved; 21.4°/mi**. Table 102 summary.
  - North-eastern States (New England, NY, PA, NJ): **5,372 mi; 1.88 curves/mi; 35.5% curved; 55.9°/mi**. Table 101 summary, as repeated in Table 102.
  - Southern States and Missouri: **about 3,511 mi** (OCR-damaged); **1.10 curves/mi; 27.6% curved; 31.5°/mi**. Table 103 summary.
  - Sub-totals within Table 103: Virginia 1,050.5 mi, 36.0% curved, 46.9°/mi. N./S. Carolina and Georgia 550 mi, 30.0% curved, 25.6°/mi. Kentucky and Tennessee 1,501.9 mi, 23.8% curved, 28.4°/mi. Missouri 408.8 mi, 20.5% curved, 25.1°/mi.
  - Source: Wellington 1893, Ch. VIII, Tables 101–103, pp. 259–265
- Wellington: "the average amount of curvature on an average railway is some **30° per mile**". A continuous 11°20′ curve contains 600° per mile, 20 times the average. **[page-read]** — Wellington 1893, §349, p. ~316
- Wellington: the Illinois Central has **only 8° of curvature per mile**, and the "very crooked" Lehigh Valley has **100° per mile**. **[page-read]** — Wellington 1893, §476 (citing Table 102)
- **Table 104, "Curvature per mile on various railways in the Rocky Mountain region which have a great amount of curvature"** (1880 Census): values of **151°, 93°, 16°, 39.5°, 48.5°, 27.3°, 420°, 327°, 278°, 30.5° per mile** appear for roads including the Colorado Central, Virginia & Truckee, Central Pacific (from San Francisco west), Utah & Northern, Union Pacific (West End) and Texas Central. **[snippet]**: the OCR scrambles the columns, so I could not reliably match values to roads. Several of these roads (Colorado Central, Utah & Northern) were narrow gauge. — Wellington 1893, Table 104, p. ~265
- European proportions: in Germany "a little over 25 per cent" of mileage is curved, and in Norway "a little more than 50 per cent". **[page-read]** — Wellington 1893, note following Table 103
- Wellington's illustrative mountain-grade layout uses sections averaging about 50°/mi ("continuous 1° curve"), 300°/mi (6°), 400°/mi (8°) and about 850°/mi (16°) of curvature, with ⅔ to ½ of the line tangent. These are illustrative figures, not survey data. **[page-read]** — Wellington 1893, §838
- Modern practice: 1° (R ≈ 5,730 ft, about 1,746 m) is treated as the maximum for high-speed freight main line, and 1–2° curves are the most common on main lines. **[snippet]** — [Trains.com, "Measuring track curvature"](https://trains.com/?p=120605)
- Wellington argues against "a weakness for very long tangents". A tangent of at least 400 ft is needed between curves for superelevation and transitions, but spending money to secure four- or five-mile tangents is bad practice. **[page-read]** — Wellington 1893, §360, p. 324

### Inferences
- **Radius-to-heading table, continuous curve [computed]** (57,296 / R degrees per km):

| Radius | per 1 km | per 5 km | per 15 km |
|---|---|---|---|
| 150 m (about 11.5°, Wellington's 600°/mi example) | 382° | 1,910° | 5,730° |
| 190 m (Horseshoe Curve) | 302° | 1,510° | 4,520° |
| 300 m | 191° | 955° | 2,865° |
| 500 m | 115° | 573° | 1,719° |
| 1,000 m | 57° | 286° | 859° |
| 1,746 m (1°) | 33° | 164° | 492° |
| 3,000 m | 19° | 95° | 286° |

  Beyond about 360° these numbers only describe helices. Real lines never curve continuously over 5–15 km.
- **Real averages in degrees per km [computed]** (degrees per mile divided by 1.609): IC 8°/mi = **5°/km**; North Central 21.4 = **13.3°/km**; "average railway" 30 = **18.6°/km**; Southern 31.5 = **19.6°/km**; North-eastern 55.9 = **34.7°/km**; Lehigh Valley 100 = **62°/km**; Rocky Mountain extremes 278–420°/mi = **173–261°/km**.
- **Implied curve and tangent structure [computed]** (from curves per mile, % curved and degrees per mile):
  - Average central angle per curve: North Central 21.4 / 0.78 = **27°**; North-eastern 55.9 / 1.88 = **30°**; Southern 31.5 / 1.10 = **29°**. So a typical curve is about 25–30° of deflection, consistently across terrain. Hillier regions have *more* curves per km, not sharper individual turns.
  - Average curve length: North Central 0.169 / 0.78 mi = **about 350 m**; North-eastern 0.355 / 1.88 = **about 305 m**; Southern 0.276 / 1.10 = **about 405 m**.
  - Average radius within the curved portion (degrees per mile divided by fraction curved): North Central 127°/mi of curve, about 2.4°, **R ≈ 725 m**; North-eastern 157°/mi, about 3.0°, **R ≈ 585 m**; Southern 114°/mi, about 2.2°, **R ≈ 810 m**. These are length-weighted means, so individual curves vary widely.
  - Average tangent between curves: North Central (1 − 0.169) / 0.78 mi = **about 1.7 km**; Southern (0.724 / 1.10) = **about 1.06 km**; North-eastern (0.645 / 1.88) = **about 0.55 km**.
- **Generator implication [computed and inferred]:** model lines as straights of about 0.5–2 km (plains toward the long end, much longer in desert) joined by discrete bends of about 25–30° each on 500–800 m radii, rather than as continuously curving paths. Over 1 km, typical cumulative turning is 5–35° (plains to hilly), and a single bend can deliver up to about 30–60°. Over 5 km, typical cumulative turning is about 65–175° (hilly), much of it cancelling, with net heading change usually well under that. Over 15 km, typical cumulative turning is about 200–520°. Values of 250–300° per km should appear only at deliberate loops or horseshoes on mountain grades.

### Gaps
- I did not locate ICC valuation reports (1910s–1920s) with total curvature per line. The 1880 Census data comes via Wellington's tables.
- I found no measured distribution of *net* heading change over sliding 1/5/15 km windows for any real line (an OSM analysis would be needed). The figures above give cumulative curvature only.
- Table 104's road-to-value mapping is unreliable because of OCR. The page image would need checking.

---

## Q4. How flat-country main lines look at map scale (long straights)

### Takeaway
Flat-country lines read at map scale as long straights with occasional gentle bends. Prairie US lines of 1880 were only about 17% curved, with tangents averaging about 1.7 km between curves, and the Illinois Central had just 8° of curvature per mile. The extreme is the Nullarbor's 478 km straight. Wellington mentions "four- or five-mile tangents" (6–8 km) as common enough to warn against overspending to get them.

### Cited Findings
- Nullarbor straight on the Trans-Australian Railway: **478.193 km (297.135 mi)**, "the longest straight track in the world". **[page-read]** — [Trans-Australian Railway, Wikipedia](https://en.wikipedia.org/wiki/Trans-Australian_Railway)
- North Central (prairie) US 1880: 16.9% curved, 0.78 curves/mi, 21.4°/mi. Illinois Central: 8°/mi. **[page-read]** — Wellington 1893, Tables 102 and §476
- Holland, "the levellest railways in Europe": 62% level (grade data only; no curvature given). **[page-read]** — Wellington 1893, note after Table 103
- Wellington cites "those four- or five-mile tangents, in moderately difficult country" as a common pattern of location. **[page-read]** — Wellington 1893, §360

### Inferences
- **[computed]** At the IC's 8°/mi (5°/km) with about 27° average bends, a bend occurs about every 3.4 mi (5.4 km). On a map, plains main lines are therefore a chain of straights about 5 km or longer with shallow bends, and desert lines can run straight for tens to hundreds of km.
- On flat ground, almost all heading change at map scale comes from aiming at the next town or avoiding obstacles, not from terrain.

### Gaps
- I did not source tangent lengths for the Stockton & Darlington or London–Birmingham. I found no claims for them in this session and did not want to rely on memory.
- I found no network-wide distribution of tangent lengths (e.g. the percentage of straights longer than 5 km).
