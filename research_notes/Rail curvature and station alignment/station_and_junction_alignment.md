# Station and junction alignment: how much railway lines change direction at through stations and junctions

Scope: standard gauge, 1830–1930 by preference; modern rules marked **[MODERN]**. Every finding is tagged **[page-read]** (I fetched and read the page) or **[snippet]** (search-result snippet or search-engine summary only; treat as weaker). Derived numbers (geometry I worked out myself) appear only under Inferences.

Research limits: about 20 tool calls. Several primary standards (RSSB RIS-7016-INS, the current EBO §6 text, Network Rail S&C tables, AREMA) are paywalled or could not be read, so some key numbers are snippet-level only.

## 1. Were platforms and station tracks laid straight or on curves? Rules limiting platform curvature, and why

### Takeaway
Every source found prefers straight (tangent) platforms, and curved platforms are treated as a tolerated defect. Modern rules either ban platforms on curves tighter than about 500–1000 m or allow a wider gap on curves. In the steam era, British inspectors already applied a stricter gap limit on curved platforms (4 in) than on straight ones (2 in), which shows that curved platforms existed but were seen as a hazard. The reasons given are the platform gap (straight carriages on a curved edge), the guard's line of sight along the train, and blind spots.

### Cited Findings
- **Steam era, UK.** In 1878, Board of Trade inspectors Sir H. Tyler and Colonel Yolland recommended that platform-to-carriage gaps "should not exceed four inches where the platforms were on the curve, and two inches where the platforms were straight." The Board "concurred" and sent the recommendation to the companies, but it was a recommendation, not a statutory rule. **[page-read]** — [Hansard HL Deb 12 July 1878](https://api.parliament.uk/historic-hansard/lords/1878/jul/12/question-observations)
- **Steam era, UK.** In 1894, MPs complained of gaps of roughly 8–10 in at the curved parts of platforms on a London line. The Board of Trade replied that an Inspecting Officer had proposed alterations in 1892 and that the gaps had been reduced "as far as practicable". The Board could postpone the opening of new stations it judged dangerous, but it had little power over existing platforms. **[snippet]** — [Hansard HC Deb 05 June 1894](https://api.parliament.uk/historic-hansard/commons/1894/jun/05/platforms-on-the-metropolitan-railway); [Hansard HC Deb 28 April 1892](https://api.parliament.uk/historic-hansard/commons/1892/apr/28/railway-stations-entrances-and-exits)
- **[MODERN] UK.** The RSSB interface standard GI/RT7016 Issue 2 (2007) is reported to bar new station platforms on horizontal curves tighter than 1000 m radius, with stepping distances considered first. That issue was withdrawn in 2010, replaced first by later GI/RT7016 issues and now by RIS-7016-INS, and I could not read the curvature clauses of the current version. **[snippet]** (search summary of a Scribd copy) — [GIRT7016 Iss 2 (Scribd)](https://www.scribd.com/document/622536633/Girt7016-Iss-2); [GIRT7016 Iss 4 catalogue entry](https://www.rssb.co.uk/standards-catalogue/CatalogueItem/GIRT7016-Iss-4)
- **[MODERN] UK, legacy tight platforms.** RSSB research project T726 (completed January 2009) studied raising the radius of "the small number of platforms" on curves under 200 m. Rolling stock must still be able to work at "a platform radius down to 160m", so a few very tight legacy platforms exist and are a recognised design constraint. **[page-read]** — [RSSB T726 catalogue page](https://www.rssb.co.uk/research-catalogue/CatalogueItem/rp000394)
- **[MODERN] Non-UK specification.** A track geometry specification ("Part 1025 Track Geometry", Issue 2, 2008, network not identified) sets 800 m as the minimum radius for any curve alongside a passenger platform in new work. **[snippet]** — [Rail track geometry spec (SlideShare)](https://www.slideshare.net/slideshow/rail-track-geometry/235224985)
- **[MODERN] Germany.** A TU Dresden track-design teaching document gives r ≥ 500 m for tracks with platforms on the inside of a curve. In the same document, continuous main lines of main railways need r ≥ 300 m and new branch lines r ≥ 180 m. This is a teaching and planning guideline, not the EBO text. **[snippet]**: I downloaded the PDF but it is a scanned image with no extractable text. — [TU Dresden, Beleg Strecken- und Bahnhofsentwurf](https://tu-dresden.de/bu/verkehr/ibv/gvb/ressourcen/dateien/download_gvb/belege/beleg-strecken--und-bahnhofsentwurf_ap.pdf)
- **[MODERN] Germany, general curve minimum.** EBO §6 sets minimum radii for continuous main tracks on new construction. Snippets give 300 m and 180 m (a later amendment changed the figure). The Bavarian EBOA gives 140 m for standard gauge. Neither snippet mentions platforms. **[snippet]** — [EBO §6](https://www.gesetze-im-internet.de/ebo/__6.html); [BayEBOA §6](https://www.gesetze-bayern.de/Content/Rtf/BayEBOA-6?all=False)
- **[MODERN] EU.** The infrastructure TSI treats minimum curve radius and platform parameters as separate sections. A Belgian-specific clause uses a 1000 m radius threshold for calculating platform offset. **[snippet]** — [TSI INF Annex 3 (ERA)](https://era.europa.eu/system/files/2022-10/Annex%203%20-%20TSI%20INF.pdf)
- **[MODERN] US.** The DOT ADA rule (49 CFR 37.42(f), as cited by FRA) allows a maximum horizontal gap of 10 in on tangent track and 13 in on curves for level boarding. In other words, curves get their own looser limit. FRA's platform-gap study lists "Relocate Platform from Curve to Tangent" as a remedy. **[snippet]** — [FRA Consolidated ADA Q&A](https://railroads.dot.gov/sites/fra.dot.gov/files/fra_net/14776/Consilidated_ADA_Q%26A.pdf); [FRA Study of Platform Gaps](https://railroads.dot.gov/sites/fra.dot.gov/files/fra_net/18508/Study_Platform_Gaps.pdf)
- **Reasons (general).** "Ideally platforms should be straight or slightly convex, so that the guard (if any) can see the whole train" when closing doors. Strongly curved platforms have blind spots, a safety hazard handled with mirrors or CCTV. Because carriages are straight, a curved platform leaves gaps, so warning signs or announcements (e.g. "Mind the gap") and sometimes moving gap fillers are used (NYC 14th St–Union Square, Times Square shuttle). **[page-read]** — [Wikipedia: Railway platform](https://en.wikipedia.org/wiki/Railway_platform)
- **Reasons (general).** The gaps on curved platforms are "geometrically intrinsic, and cannot be eliminated as long as the platform is located on a curved or banked segment of track". **[snippet]** — [Wikipedia: Platform gap](https://EN.wikipedia.com/wiki/Platform_gap)

### Inferences
- Platforms on curves of 1000 m or more look almost straight at map scale. A 300 m platform on R = 1000 m turns through 300/1000 rad ≈ 17°. On R = 500 m it turns ≈ 34°, and on R = 160 m (the tightest UK legacy case) ≈ 107°. So a 60° turn inside the platform length needs a radius below about 290 m for a 300 m platform, which puts it in the tightest-legacy class (derived).
- In practice, though, most platforms are straight, so the change of direction across the platform is close to 0° (derived from the stated preferences above). Even a 1000 m platform curve is a "tolerated" case.
- In the steam era the rule was a gap limit, not a radius limit. The 4 in curved limit still restricts curvature indirectly, because the gap grows with carriage length divided by radius.

### Gaps
- No 19th-century numeric minimum platform radius was found from the Board of Trade, Prussian/Reichsbahn (BO 1904/1928 or EBO 1928) or US sources. The 1892 Board of Trade "Requirements" schedule was not reached.
- I could not read the current RIS-7016-INS curvature clause or the full EBO and Ril 813 platform-curve wording.
- No AREMA or US railroad-era rule on platforms being on tangent was read.

## 2. Change of direction at through stations versus open line; do lines straighten through stations? Famous curved stations

### Takeaway
No source states a quantitative rule such as "lines deviate X° at stations". However, preferences for straight and level platforms, and the tighter limits on platform curvature than on open-line curvature (roughly 500–1000 m at platforms versus 180–300 m minimum on open main line in modern German guidance), together imply that stations sit on the straightest part of the alignment. The well-known curved stations (York, Newcastle) were curved to fit approaches from several directions in big cities. They are cited as remarkable, and York forced through expresses to slow right down.

### Cited Findings
- **York (1877).** The station was built as a through station outside the city walls. The 1841 station inside the walls "could not facilitate through traffic", so London–Newcastle trains had to reverse. The new station has a large curved train shed. Wikipedia gives no radius. **[page-read]** — [Wikipedia: York railway station](https://en.wikipedia.org/wiki/York_railway_station)
- **York (1930s account).** The non-stopping "Flying Scotsman" passed through York "very slowly on account of the sharpness of the curve", and heavy expresses had "a difficult start". Platform 5 (main down) was 1,575 ft long. Platform 4 (up) was 1,701 ft and "curves round toward the Scarborough branch". The Scotland main line leaves the north end curving west before turning north and rejoins the freight lines at Poppleton Junction, just over 1.5 miles from the platform end. The London line joins at Chaloner's Whin Junction, 2 miles south. No radius is given. **[page-read]** — [Railway Wonders of the World: York Station](https://railwaywondersoftheworld.com/york-station.html)
- **York structure.** The roof is about 800 ft long, 42 ft above the platforms, "on a sharp curve" with 3 rows of cast-iron columns, and the girders follow the curve of the platforms. **[snippet]** — [ICE: York railway station](https://www.ice.org.uk/what-is-civil-engineering/what-do-civil-engineers-do/york-railway-station); [Victorian Web](https://www.victorianweb.org/victorian/technology/railways/48.html)
- **Newcastle Central (1850).** Dobson placed the station "on a broad curve to front Neville Street so as to accommodate the alignment of the approaching railways at east and west". The shed is curved to give platforms up to 1,335 ft (407 m). Two more curved sheds were added in 1892–94. No radius was found. **[snippet]** — [Newcastle HER / Sitelines SMR 4130](https://sitelines.newcastle.gov.uk/SMR/4130); [Wikipedia: Newcastle railway station](https://en.wikipedia.org/wiki/Newcastle_railway_station)
- **Station siting (general textbook practice).** Railway engineering course notes list adequate land, a level area, alignment and accessibility among the station-site factors. **[snippet]** — [Railway Engineering (Scribd)](https://www.scribd.com/document/419993374/Railway-Engineering)
- **Legacy tight platforms are rare.** RSSB describes "the small number of platforms" on curves under 200 m. **[page-read]** — [RSSB T726](https://www.rssb.co.uk/research-catalogue/CatalogueItem/rp000394)

### Inferences
- York and Newcastle are the textbook examples precisely because they are unusual. Both are big-city stations squeezed between old city fabric and approaches from two or more directions. An ordinary intermediate station on a country line does not face that constraint.
- Even York's curve covers only part of the overall direction change. The real change between the London and Scotland lines builds up over several miles (Chaloner's Whin, 2 mi south, to Poppleton, about 1.5 mi north). From the account, the Scotland line "curves west before turning north" outside the platforms. This is derived from the page; no angle is published.
- For a generator: at a typical through station, the change of heading across the station limits (platforms plus the turnouts at each end, roughly 300–800 m) should be close to 0°, perhaps up to about 10–20°. Larger values (30°+) should be reserved for rare, constrained big-city stations. The numbers are derived from the platform-radius rules in section 1, not from a published statistic.

### Gaps
- No published radius was found for York or Newcastle. Specialist sources (NER engineering histories, Historic England listings) would be needed.
- No study measuring heading change at stations versus open line was found.
- No 19th-century handbook statement saying "stations shall be on straight and level track" was read in full. The preference is well known from engineering practice but is not quoted here from a primary source.

## 3. Junction geometry: turnout numbers and angles, diverging speeds, separation distance, junction station layouts, map-scale angle

### Takeaway
Branches leave the main line at very small angles: a turnout's crossing angle is only about 2–8° (1 in 7.5 to 1 in 26.5). The 1920s British junction standard was 1 in 12 on a 1,379 ft (420 m) radius. In German practice, standard junction turnouts are 1:9 to 1:14, good for 40–80 km/h diverging. The large angle between two lines seen on a map builds up afterwards, along the branch's own curve. German wedge stations (Keilbahnhof) are laid out so that the lines finish separating before the platforms, with each line's platforms on its own leg, so the lines run closely side by side, splaying slightly, through the station.

### Cited Findings
- **US frog numbers.** The number N means the rails are 1 unit apart at N units from the frog point: on a No. 12, 1 unit apart 12 units from the frog. A No. 6 is a typical low-speed yard switch, and wyes are generally low-speed yard switches. FRA figures: No. 26.5 for 60 mph diverging, No. 32.7 for 80 mph. **[page-read]** — [Wikipedia: Railroad switch](https://en.wikipedia.org/wiki/Railroad_switch)
- **UK designations.** The letter gives switch length and radius and the number gives the crossing angle: A7 is very short (docks), E12 is a "fairly high-speed mainline turnout". Switched diamonds are used where divergence is shallower than 1 in 8. **[page-read]** — [Wikipedia: Railroad switch](https://en.wikipedia.org/wiki/Railroad_switch)
- **LMS 1928 standard drawings (era-appropriate).** B: 613 ft (187 m) radius, simple crossover, 1 in 8. C: 980 ft (299 m), scissors or simple crossover, 1 in 10. D: 1,379 ft (420 m), double-track junction switch, 1 in 12. **[page-read]** — [Wikipedia: Railroad switch](https://en.wikipedia.org/wiki/Railroad_switch)
- **German standard turnouts (DB Regelweichen), radius – crossing ratio – diverging speed – angle:**
  - 190 m – 1:7.5 – 40 km/h – 7.59°
  - 190 m – 1:9 – 40 km/h
  - 300 m – 1:9 – 50 km/h – 6.34°
  - 500 m – 1:12 – 60 km/h – 4.76°
  - 760 m – 1:14 – 80 km/h – 4.09°
  - 1200 m – 1:18.5 – 100 km/h – 3.09°
  - 2500 m – 1:26.5 – 130 km/h – 2.16°

  **[page-read]** — [de.wikipedia: Weiche (Bahn)](https://de.wikipedia.org/wiki/Weiche_(Bahn))
- **German historical speeds.** Before the 1980s, typical German diverging speeds were "40 bis 100 km/h", and the same remained the DR standard until reunification. The 1:26.5 / 2500 m turnout (130 km/h) was developed in the 1960s for Ludwigshafen Hbf. High-speed turnouts from 1984 allow 160–200 km/h diverging. The Reichsbahn standardised turnouts in 1931, but the article lists no ratios from that standard. **[page-read]** — [de.wikipedia: Weiche (Bahn)](https://de.wikipedia.org/wiki/Weiche_(Bahn))
- **[MODERN] High-speed turnouts.** EW 60-6000/3700-1:32.5 for 160 km/h, 1:42 for 200 km/h. HS2 turnouts up to 382 m long for 230 km/h diverging. **[page-read]** — [de.wikipedia: Weiche (Bahn)](https://de.wikipedia.org/wiki/Weiche_(Bahn))
- **[MODERN] UK junction speeds.** A RAIB example of a junction divergence has a 25 mph (40 km/h) permanent speed restriction. The figure of 60 mph as the early Network Rail maximum for diverging pointwork comes from a forum and is unverified. **[snippet]** — [RAIB Summary of Learning 11: Overspeeding](https://www.gov.uk/government/publications/summary-of-learning-11-overspeeding-v1-june-2026/summary-of-learning-11-overspeeding-v1-june-2026); [railforums thread](https://www.railforums.co.uk/threads/which-crossover-has-the-highest-speed-limit.240924/page-2)
- **Keilbahnhof (wedge station).** A Trennungsbahnhof where one line splits into two, with the split completed before the passenger facilities. The station building usually stands in the wedge between the diverging tracks, and platforms lie along each leg. In an Inselbahnhof (island station), by contrast, the final separation comes after the station building. The article gives no angle or divergence distance. **[page-read]** — [de.wikipedia: Keilbahnhof](https://de.wikipedia.org/wiki/Keilbahnhof)
- **Keilbahnhof variants and examples.** The Dreiecksbahnhof (platforms on all three sides of a triangle) is rare; Ludwigshafen (Rhein) Hbf is the main German example and Herlasgrün another. Three-way splits are "außerordentlich selten". Examples: Appenweier, Hagenow Land (with a Keilbahnsteig, a wedge platform); Wunstorf has been a Keilbahnhof since 1906 and was formerly an Inselbahnhof; Nordstemmen was originally an Inselbahnhof. **[page-read]** — [de.wikipedia: Keilbahnhof](https://de.wikipedia.org/wiki/Keilbahnhof)
- **Junction types.** Junctions are flat (level) or flying (grade-separated; higher capacity, expensive). Triangles let trains run either way. In the UK, junction stations are often named after the next station on the branch (e.g. Yeovil Junction), and trains are split or joined there. Junctions limit network capacity more than plain line. **[page-read]** — [Wikipedia: Junction (rail)](https://en.wikipedia.org/wiki/Junction_(rail))
- **Junction location relative to the station (York example).** The London line joins 2 miles south of York at Chaloner's Whin Junction. The Leeds line joins at Church Fenton (11 mi) with four tracks onward to York. The Scotland main and freight lines rejoin at Poppleton Junction (about 1.5 mi north). So converging routes often meet well outside the station and run parallel into it. **[page-read]** — [Railway Wonders of the World: York](https://railwaywondersoftheworld.com/york-station.html)

### Inferences
- **Divergence angle at the turnout.** The crossing angle is atan(1/N): 1:8 ≈ 7.1°, 1:9 ≈ 6.3°, 1:10 ≈ 5.7°, 1:12 ≈ 4.8°, 1:14 ≈ 4.1°. So the "junction angle" at the switch itself is only 4–7° in steam-era practice (derived).
- **Distance to clear separation.** For a 1:9 / 300 m turnout, the branch reaches the crossing angle after about R·sin α ≈ 33 m of curve, with about 1.8 m lateral offset. Reaching normal track spacing of about 4–4.5 m takes roughly another 20–25 m at 1:9. Track-level separation is therefore achieved within about 60 m (derived, approximate). At map scale (km), the branch is indistinguishable from the main line for the first few hundred metres unless it curves away on its own alignment.
- **Map-scale angle.** The visible angle between two lines at a junction depends on the branch's onward curve, not on the turnout. For example, a branch that keeps curving at R = 400 m reaches a 30° heading difference about 210 m beyond the turnout and 60° about 420 m beyond it (derived). Where the junction is a station (Keilbahnhof), the two legs run nearly parallel past their platforms, so the visible splay happens beyond the platform ends. In a generator, a branch that departs a junction station at a large angle within the station limits is unrealistic. It should leave at a few degrees, run alongside for the platform length, and then curve away.
- **Era speeds.** 1:8–1:12 turnouts (187–420 m radius) correspond to roughly 25–50 mph diverging, consistent with the 40–60 km/h of German 1:9–1:12 turnouts. This is derived by analogy, and I found no steam-era British diverging-speed table.

### Gaps
- No 19th-century (pre-1900) turnout-ratio or junction-speed tables were found. British practice of 1 in 8 to 1 in 12 is documented only from the 1928 LMS drawings, and Prussian/Länderbahn ratios (e.g. 1:9 and 1:10 with 190 m radius) were not confirmed from a source.
- No published statistic gives the typical angle between two lines at a junction station at km scale.
- No source was found on the typical distance over which branches ran parallel to the main line into a junction station, beyond the York example.

## 4. Where do lines make their big direction changes: between stations or at stations?

### Takeaway
I found no rule stating "turn between stations, not at them". The combination of straight-platform preferences, platform-radius limits stricter than the open-line minimum, junctions placed outside stations with parallel running inside (York), and wedge stations where the split finishes before the platforms all points the same way: big heading changes happen on the open line or at junction throats outside the platforms.

### Cited Findings
- Platform radius rules are stricter than open-line rules: ≥ 500 m at platforms (inside of curve) versus ≥ 300 m on continuous main lines and ≥ 180 m on new branch lines (German teaching guidance), and 1000 m at UK platforms (GI/RT7016 Iss 2). **[snippet]** — [TU Dresden](https://tu-dresden.de/bu/verkehr/ibv/gvb/ressourcen/dateien/download_gvb/belege/beleg-strecken--und-bahnhofsentwurf_ap.pdf); [GIRT7016 Iss 2](https://www.scribd.com/document/622536633/Girt7016-Iss-2)
- Curved platforms carried tighter gap tolerances in the steam era (4 in curved versus 2 in straight, 1878), and "Relocate Platform from Curve to Tangent" is a modern US remedy. **[page-read]** / **[snippet]** — [Hansard 1878](https://api.parliament.uk/historic-hansard/lords/1878/jul/12/question-observations); [FRA platform gaps study](https://railroads.dot.gov/sites/fra.dot.gov/files/fra_net/18508/Study_Platform_Gaps.pdf)
- At York, the Scotland line's turn happens outside the north end of the station ("curves west before turning north"), and junctions lie 1.5–2 miles out. **[page-read]** — [Railway Wonders of the World: York](https://railwaywondersoftheworld.com/york-station.html)
- Curvature at stations had operational costs: York's curve forced non-stopping expresses to pass "very slowly" and made heavy starts difficult. **[page-read]** — [Railway Wonders of the World: York](https://railwaywondersoftheworld.com/york-station.html)
- Newcastle was curved specifically to reconcile approaches from east and west, a city-site constraint. **[snippet]** — [Newcastle HER](https://sitelines.newcastle.gov.uk/SMR/4130)

### Inferences
- Owner's hypothesis: "real lines deviate far less at stations than even their tightest open-line curves allow." The evidence supports it. Platform radius limits are 1.7–5× the open-line minimum, the default is straight, and curved stations are notable exceptions found at constrained city sites.
- Suggested generator parameters (derived, not sourced as a rule):
  - Ordinary through station: heading change across the station of about 0–10°.
  - Constrained large-city station: up to about 20–30°, rare.
  - Junction station: the legs leave at the turnout angle (about 4–7°), run nearly parallel past the platforms, and the large angle between lines opens beyond the station throat over a few hundred metres.
  - Large direction changes belong on the open line between stations.
  - A 60° turn inside any station is outside normal practice. Even York, a famously sharp case, spreads its overall direction change over miles.

### Gaps
- No steam-era statistical survey of station alignment was found, nor any explicit published rule on where an alignment should change direction relative to stations.
- Exact radii for York and Newcastle are unknown, so their in-station heading change cannot be quantified.
