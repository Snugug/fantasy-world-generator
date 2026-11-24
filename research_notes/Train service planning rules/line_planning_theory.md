# Line Planning Theory (Railway Operations Research): How Train Services Are Derived From a Track Network

Source-reading notes. "[fetched]" means I read the full text, or the relevant section of it. "[snippet]" means the claim comes only from a search-result summary or abstract and the full text was not read. Primary texts read in full or in part:
- Schmidt & Schöbel, "Planning and optimizing transit lines" (arXiv 2405.10074, 2024), a survey chapter. Read via HTML, in two passes.
- Pfetsch / Borndörfer / Liebchen, TU Berlin lecture notes "Line Planning" (WS 2006/07). Text extracted from the PDF.
- Pätzold, Schiewe, Schiewe & Schöbel, "Look-Ahead Approaches for Integrated Planning in Public Transportation" (ATMOS 2017). Text extracted.
- LinTim software documentation (Göttingen/Kaiserslautern), §2.2–3.3 and §4.2 (line pool, line concept, load generation). Text extracted.
- Burggraeve, Bull, Vansteenwegen & Lusby, "Integrating robust timetabling in line plan optimization for railway systems" (KU Leuven/DTU). Text extracted.

Schöbel's OR Spectrum 2012 survey (Springer) was paywalled and could not be read. Its content is covered through the 2024 Schmidt/Schöbel successor survey and through LinTim, which implements Schöbel-group models. The full text of Goossens/van Hoesel/Kroon 2006 was downloaded but could not be decoded (it uses a custom font encoding). Its models are taken from the Pfetsch lecture notes, which reproduce them.

---

## 1. Formulation, line pool, and candidate-line generation

### Takeaway
Line planning takes a public transport network (PTN: stations as nodes, track links as edges), an origin–destination (OD) demand matrix and per-edge frequency bounds. It chooses (a) a set of lines, each a simple path between two terminals, from a candidate **line pool**, and (b) an integer frequency for each line, so that every edge's total frequency lies between its lower and upper bound. Pools are generated in four ways: terminal-to-terminal enumeration, k-shortest paths per OD pair, a minimum-spanning-tree heuristic, or on-the-fly column generation. The quality of the pool strongly affects the final line plan.

### Cited Findings
- **Core definitions.** The PTN G=(V,A) has stops/stations as nodes and links as arcs, labelled with distance or travel time. "A line corresponds to a path in the public transport network G". The line generation problem "constructs a line pool of candidate lines". Selection picks a subset (the line plan). The frequency f_l is a natural number of trips per period T (often 1 hour), and f_l = 0 means the line is not selected. Line plan plus frequency vector is the **line concept**. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **Terminals are explicit model input.** There are terminal sets T_1…T_M ⊆ V, one per mode, "where lines can start and end". "A line of mode i is a path in G_i connecting two (different) terminals of T_i". Paths are always simple (no repeated nodes), and "it is possible to consider additional constraints on the formation of lines such as a maximum length". In the Potsdam case figure, large nodes are terminals and small nodes are stations. [fetched] — [Pfetsch/Borndörfer TU Berlin lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **History.** In the 1960s, long line routes were built "by adjoining small pieces". In the 1980s these were improved by local search. Integer programming arrived in 1997 with Bussieck, Kreuzer & Zimmermann (maximise direct travellers) and Claessens, van Dijk & Zwaneveld (minimise cost). Goossens, van Hoesel & Kroon later improved the cost model. These early models assume a fixed system split. Borndörfer, Grötschel & Pfetsch and Schöbel & Scholl dropped that assumption by routing passengers freely. [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf). The first transit line planning paper dates from 1925 (Patz). [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **No optimiser in day-to-day practice (as of 2007).** "there are to the best of our knowledge no optimization methods in practical use for line planning", because the problem is multi-criteria. The aim is decision support for human planners. [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Pool generation methods implemented in LinTim** (`lpool_model`):
  - `tree_based`: an MST-based heuristic that "computes a line pool that at least allows for a feasible line concept for a given load".
  - `restricted_line_duration`: the same heuristic plus constraints on line duration.
  - `k_shortest_paths`: "computes the k shortest path for all OD pairs as line pool", then deletes lines nested inside other lines.
  - `terminal-to-terminal`: "enumerates the complete line pool, starting and ending each line at a terminal". The docs warn this "may result in large computation times and a large number of lines".
  [fetched] — [LinTim documentation](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Tree-based heuristic (Gattermann, Harbering & Schöbel 2017), as documented in LinTim:**
  - The algorithm "iteratively creates minimal spanning trees". Lines are created on each tree in three ways: (1) leaf to leaf of the MST, (2) leaf to terminal, (3) terminal to terminal. **"terminals are nodes of a high node degree."**
  - Each iteration: determine preferred edges; compute MSTs and create lines until preferred edges are "covered sufficiently often"; test whether a feasible line concept exists in the pool.
  - In the first iteration, preferred edges are those used most by OD shortest paths. Later, edges whose original lower frequencies cannot be met become preferred. MST edge weight is 0 for preferred edges and physical length otherwise.
  - Parameters:
    - `lpool_node_degree_ratio`: the fraction of the maximum node degree a node must reach to count as a terminal. Degree is counted from PTN edges in the first iteration and from lines passing the node later.
    - `lpool_ratio_od`: the share of most-used edges that are preferred in the first iteration.
    - `lpool_min_cover_factor`: a preferred edge must be covered ⌈f_min_e × factor⌉ times.
    - `lpool_max_cover_factor`: a line may not push an edge's coverage above f_max_e × factor.
    - `lpool_min_edges`: minimum edges for leaf→terminal and terminal→terminal lines.
    - `lpool_min_distance_leaves`: minimum Euclidean distance between two leaves for a leaf-to-leaf line.
    - `lpool_add_shortest_paths` / `lpool_ratio_shortest_paths`: add OD shortest paths as lines when the OD volume reaches a given share of the maximum OD volume.
  - All generated lines are cycle-free.
  - Optional restrictions: `lpool_restrict_terminals` (lines must start/end at listed terminals), `lpool_restrict_turns` (forbidden turns), and forbidden edges.
  [fetched] — [LinTim documentation](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Complexity and pool quality.** Gattermann et al. (2017) show line generation is "(strongly) NP-hard" when a bounded number of feasible lines is sought. Friedrich et al. (2017a) and Migl et al. (2024) report that pool quality has a significant effect on solution quality. Column generation (Borndörfer et al. 2007) generates lines during optimisation instead of using a pool. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1). Paper metadata: Public Transport 9 (2017) 7–32, DOI 10.1007/s12469-016-0127-x [snippet] — [IDEAS/RePEc](https://ideas.repec.org/a/spr/pubtra/v9y2017i1d10.1007_s12469-016-0127-x.html)
- **Detour constraint on candidate lines.** Suman & Bolia (2019) allow an existing line to be replaced by a new line with the same terminals, where "line length may not deviate by more than a given factor from the shortest path from start to end terminal". [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1). Borndörfer et al. likewise list as "important in practice" the constraints "that the length of a line should not deviate too much from a shortest path between its endpoints or bounds on the number of lines using an edge". They implement a bound on the number of edges per line. [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Real pool sizes.** Goossens et al.'s Dutch instances:

  | Instance | Nodes | Edges | Pool size \|L\| | Frequencies {…} | Carriages {…} |
  |---|---|---|---|---|---|
  | SP98IR | 44 | 44 | 420 | {1,2} | {3..12} |
  | SP98IC | 41 | 46 | 627 | {1,2} | {3..15} |
  | SP98AR | 118 | 134 | 913 | {1,2,3,4} | {2..10} |
  | SP97IC | 40 | 52 | 831 | {1,2} | {3..15} |
  | SP97AR | 141 | 177 | 1212 | {1..4} | {1..5} |

  [fetched] — [Pfetsch lecture notes, Table 4.2](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf). The German ICE test network has 250 stations and 326 edges. Its pool was supplied by Deutsche Bahn, with period T = 60 min. [fetched] — [Pätzold et al. ATMOS 2017](https://drops.dagstuhl.de/storage/01oasics/oasics-vol059_atmos2017/OASIcs.ATMOS.2017.17/OASIcs.ATMOS.2017.17.pdf)

### Inferences
- A generator can copy the textbook pipeline directly:
  1. Pick terminals: high-degree nodes, network leaves (track ends), and major cities.
  2. Build a pool: the shortest path between each relevant terminal pair, filtered by a detour factor and a minimum number of edges.
  3. Compute edge loads from OD demand.
  4. Choose a subset with frequencies so that every edge is covered between f_min and f_max.
- Pools are about 10× the number of edges in the Dutch instances (420–1212 lines for 44–177 edges). Final line plans are much smaller (see §5).
- The "high node degree = terminal" rule is a crude proxy. For a believable map it should be combined with "leaf of the track network" and "large city", all of which the MST heuristic already treats as line endpoints.

### Gaps
- Default numeric values of the LinTim parameters (e.g. `lpool_node_degree_ratio`) were not found in the documentation sections extracted.
- The full Gattermann et al. 2017 paper (proofs, experiments on pool size) could not be read (paywall/403).

---

## 2. Cost-oriented vs passenger-oriented models; the cost/service trade-off

### Takeaway
There are two families of objective.
- **Cost models** (Claessens et al. 1998; Goossens et al. 2004/2006) minimise operator cost subject to edge frequency bounds. Line cost is a fixed cost plus a per-km cost plus vehicles needed, where vehicles = ⌈round-trip time × frequency / period⌉.
- **Passenger models** maximise direct travellers (Bussieck et al. 1997), minimise travel time including transfer penalties (Schöbel & Scholl change-and-go), or use a weighted sum λ·cost + (1−λ)·travel time (Borndörfer et al. 2007).

The fixed per-line cost is the term that discourages many short lines. The direct-traveller and transfer terms reward long through lines.

### Cited Findings
- **Two competing objectives.** Planners minimise the operating cost of lines and minimise user discomfort, which is measured as total travel time, number of transfers, or both. "on the one extreme one would install a line for every passenger, which would be unaffordably expensive, on the other extreme a reduced core system would inflict extremely long traveling times". [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Direct-travellers model (Bussieck, Kreuzer & Zimmermann).**
  - Objective: maximise Σ y_lst, the number of passengers travelling s→t on line l without transfer.
  - Subject to: f_min_e ≤ Σ_{l∋e} f_l ≤ f_max_e; Σ_l y_lst ≤ d_st; Σ_{st∈l} y_lst ≤ κ f_l (line capacity).
  - Lower bound per edge: f_min_e = ⌈load_e / κ⌉.
  - Tested on the German and Dutch intercity networks.
  - Flaw: the model ignores non-direct passengers in its capacity constraints.

  [fetched] — [Pfetsch lecture notes §4.2.1](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Feasibility is NP-complete.** Deciding whether any line subset with integer frequencies satisfies all edge bounds is NP-complete (Bussieck 1997). It becomes trivial when the upper bounds are large: you only need every edge to be covered by some line. [fetched] — [Pfetsch lecture notes, Prop. 4.1](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Cost model (Claessens, van Dijk & Zwaneveld; refined by Goossens, van Hoesel & Kroon).**
  - Objective: min Σ_l ⌈f_l T_l / T⌉ (C_t + C_c z_l) + d_l f_l (c_t + c_c z_l). Here f_l is frequency, z_l is carriages per train, T_l is "the total time needed for l in back and forth direction" (turn-around/cycle time), T is the period, d_l is line length, C are fixed costs per train/carriage, and c are operating costs per km.
  - Worked example: "for T = 60 min, f_l = 2, T_l = 31 min, we need two trains, while for T_l = 30 min, we would need only one".
  - The model "ignores the travelers interests, e.g., the number of transfers" but transports all passengers.

  [fetched] — [Pfetsch lecture notes §4.2.3](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Basic cost model in the survey.** min Σ c_l f_l, giving "a line concept with minimal cost in which all passengers can travel on their shortest paths in the PTN". c_l is "composed by a constant fixed cost and costs related to the length of the line and the time needed for a complete round-trip". Vehicles under line-pure schedules ≈ Σ_l time_l·f_l / T. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **"Traditional" line cost.** cost_l = cost_fix + c·length_l. [fetched] — [Pätzold et al. 2017](https://drops.dagstuhl.de/storage/01oasics/oasics-vol059_atmos2017/OASIcs.ATMOS.2017.17/OASIcs.ATMOS.2017.17.pdf)
- **LinTim line cost.** cost_l = lpool_costs_fixed + Σ_e lpool_costs_length·length_e + lpool_costs_edges + lpool_costs_vehicles·⌈(duration_l + vs_turn_over_time)/period_length⌉. [fetched] — [LinTim documentation §3.2.5](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Change-and-go model (Schöbel & Scholl).**
  - Objective: minimise Σ_p τ_p y_p (passenger travel time), subject to demand routing, line capacity on each arc, at most one frequency per line, and a cost budget Σ C_l x_r ≤ B.
  - The graph is expanded with one edge per line per track edge, plus transfer arcs. Weights can count transfers (weight 1 on transfer arcs) or add a transfer time.
  - The problem is NP-hard.

  [fetched] — [Pfetsch lecture notes §4.3.1](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Variable-lines model (Borndörfer, Grötschel & Pfetsch).**
  - Objective: min λ Σ (C_l x_l + c_l f_l) + (1−λ) Σ τ_p y_p, with λ ∈ [0,1] trading cost against travel time.
  - "Including fixed costs allows to consider objectives such as minimizing the number of lines". Fixed costs were introduced "to reduce the number of lines and decrease the likelihood of low frequencies".
  - Lines are generated by column generation. The line pricing problem is a longest-path problem; passenger pricing is a shortest-path problem.
  - Tested on Potsdam.

  [fetched] — [Pfetsch lecture notes §4.4](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf); journal: Transportation Science 41(1) 2007 [snippet] — [IDEAS](https://ideas.repec.org/a/inm/ortrsc/v41y2007i1p123-132.html)
- **LinTim mixed model.** The weighted-sum `mult-cost-direct` model mixes the cost model (weight 1) and the direct-traveller model (weight 0) via `lc_mult_relation`. [fetched] — [LinTim documentation](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Waiting/transfer time approximation.** About T/(2·f_l). Gatt et al. (2022) use 55 min for low frequencies. "low frequencies" means below 6 per hour. Revenue/profit models use distance-proportional fares. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **Costs are dominated by vehicle count.** In integrated evaluation, costs "are determined to a large amount by the number of vehicles needed". Full cost = c1·driving minutes + c2·km + c3·vehicles + c4·empty minutes + c5·empty km. [fetched] — [Pätzold et al. 2017](https://drops.dagstuhl.de/storage/01oasics/oasics-vol059_atmos2017/OASIcs.ATMOS.2017.17/OASIcs.ATMOS.2017.17.pdf)

### Inferences
- A generator can score candidate line sets with a simple scalarisation:
  - cost = Σ_lines (F_fixed + c_km·length + c_veh·⌈f·cycle_time/T⌉)
  - passenger term = −(weight × direct-traveller passenger-km) + transfer penalty
- The fixed term F_fixed sets how many lines appear. A higher value gives fewer, longer lines; a lower value gives many short shuttles.
- The direct-traveller objective pulls lines to be long and to link big OD pairs (city to city) without breaks. The cost objective pulls lines to match the per-edge load profile: lines end where load drops.

### Gaps
- I found no source that gives "typical" values for the fixed-cost vs per-km ratio or for λ.

---

## 3. Choosing service termini (why lines end where they do)

### Takeaway
In the models, termini are (a) given terminal sets: stations that can turn trains, often high-degree hubs; (b) leaves of the network; or (c) chosen implicitly, because cost models end lines where edge load (f_min) drops. Operational research adds hard constraints. A line's cycle time should fit the timetable period minus the minimum turnaround, and terminals without shunting capacity force trains to turn on the platform. Some line lengths are then infeasible.

### Cited Findings
- **Terminal sets are input.** Lines must run between two terminals of the mode's terminal set. [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf). LinTim can restrict lines to start/end at a given `Terminals.giv` list. Its heuristic otherwise defines terminals as "nodes of a high node degree" and also ends lines at MST leaves. [fetched] — [LinTim documentation](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Turnaround fit (look-ahead pool generation).** For minimum turnaround time L_min and maximum buffer β, a line's one-way duration should satisfy T/2 − L_min − β ≤ dur_l mod (T/2) ≤ T/2 − L_min. This ensures "the vehicle has enough time to start the trip belonging to the backwards direction of the same line and has to wait no more than β minutes". The round trip then differs from an integer multiple of the period by at most 2β.
  - Vehicles per line ≈ ⌈2(dur_l + L_min)/T⌉.
  - Empty (layover) time after a trip = T/2 − (dur_l mod T/2).
  - Using these pools and costs lowered total cost. In the grid test, the β ≥ 10 setting "implies no restrictions on the line lengths" (with T = 20 min).

  [fetched] — [Pätzold et al. 2017 §4.1–4.2, §5](https://drops.dagstuhl.de/storage/01oasics/oasics-vol059_atmos2017/OASIcs.ATMOS.2017.17/OASIcs.ATMOS.2017.17.pdf). The same interval is implemented as LinTim `restricted_line_duration`, with parameters `vs_turn_over_time`, `lpool_restricted_maximum_buffer_time` and `lpool_restricted_allow_half_period`. [fetched] — [LinTim documentation §3.2.2](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Terminal shunting capacity makes some lines infeasible.** In the Copenhagen S-tog case, "trains are forced to turn on their platform in their terminal stations due to a lack of shunting area". With restricted shunt capacity, a line l is "infeasible on its own" unless some integer k satisfies 2T_l + ntt_start + ntt_end ≤ (P/f_l)·k ≤ 2T_l + 2P/f_l. Here T_l is one-way travel time, ntt is the "necessary turn time" at each terminal, and P is the period. "neglecting turn restrictions can lead to infeasible timetables." Their heuristic changes the "time length of the critical line" to gain buffer time and improve robustness. [fetched] — [Burggraeve et al., KU Leuven/DTU](https://lirias.kuleuven.be/retrieve/fcd3c3fa-5901-4824-bf4c-1d240d33e70e)
- **Demand-drop termini.** The per-edge lower bound f_min_e = ⌈d_e/C⌉, where d_e is the sum of the OD flows routed over edge e. A cost-minimising selection therefore puts more line-frequency on high-load edges and ends lines where the cumulative frequency requirement steps down. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)

### Inferences
- Rules for picking a believable terminus:
  1. Major city or hub (high degree), which is where turnback tracks and depots plausibly sit.
  2. End of line (leaf).
  3. Station where edge load drops sharply, so one service suffices beyond it or none is needed.
  4. Optionally, a station where cycle time fits the clock period: one-way time ≈ k·T/2 − turnaround.
- Junction-only stations with no city weight are poor termini, because the models only treat hubs and leaves as endpoints.

### Gaps
- No source fetched discusses depot location explicitly as a terminus driver in line planning models. Depots appear in vehicle/rolling-stock scheduling, which was outside these texts.
- I found no fetched source that quantifies turnback capacity per station class (e.g. trains/hour per terminal track).

---

## 4. Why a network is not one long service; length limits and per-edge bounds

### Takeaway
Theory gives several reasons a network is not covered by one long service:
- Simple paths only, and lines must run between terminals.
- Demand differs by edge, so one line at one frequency would overserve the light edges. This is exactly what the cost model penalises via km and vehicle cost.
- Per-edge upper frequency bounds come from track capacity.
- Cycle-time and turnaround fit.
- Robustness: buffer times between trains limit delay propagation.

Models bound line length mostly indirectly: a detour factor against the shortest path, a maximum number of edges, or a duration window modulo the period. Typical lines are expected to span about √n stations in a planar grid and log n in tree-like networks.

### Cited Findings
- **Constraints planners impose.** Line length close to the shortest path between endpoints, and "bounds on the number of lines using an edge… Such constraints are important in practice". The notes argue that bounds on the number of edges per line are practically relevant: "A typical line starts in the outer regions of the network, passes through the center, and ends in another outer region; we would expect such a line to be of length O(√n)". In tree-like networks with node degree ≥ 3, path lengths are only O(log n). [fetched] — [Pfetsch lecture notes §4.4.1](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Upper frequency bound per edge.** U_a may reflect "infrastructure capacity (safety headways in rail)" or noise limits. "Small upper bounds U_a lead typically to less expensive line concepts". [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **LinTim upper bound.** Either a fixed value (`load_generator_fixed_upper_frequency`) or a multiple of the lower bound (`load_generator_upper_frequency_factor`). The lower bound can be inflated by `load_generator_lower_frequency_factor` (rounded up). [fetched] — [LinTim documentation §4.2](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Robustness.** "Appropriate and sufficiently large buffer times between train pairs are needed to reduce the risk of delays being propagated from one train to the next". Modifying the time length of the critical line improved minimum buffer time "in eight out of ten studied cases", with operator and passenger cost staying close to optimal. [fetched] — [Burggraeve et al.](https://lirias.kuleuven.be/retrieve/fcd3c3fa-5901-4824-bf4c-1d240d33e70e)
- **Running-time supplements.** Kroon's work finds that "the effectiveness of these supplements highly depends on the location within a train line". [snippet] — [ERS 2003 090 LIS, Erasmus](https://repub.eur.nl/pub/1076/ERS%202003%20090%20LIS.pdf). Vromans/Dekker/Kroon: the Dutch national network is more vulnerable to disruption than metros because of network-wide delay propagation. [snippet] — same source
- **Delay vs route length.** A Swedish capacity-analysis thesis reports a correlation between route length and median delay and normalises delay by length. The excerpt was fragmentary and the direction is unclear. [snippet] — [KTH/DiVA railway capacity analysis](https://www.diva-portal.org/smash/get/diva2:850511/FULLTEXT01.pdf)
- **Planning stages and circulation.** Line planning is followed by timetabling (PESP) and then vehicle scheduling and crew scheduling. Done sequentially, this gives high vehicle costs. In "S-first" ordering, each line gets turnaround activities in [L_min, L_min + 2β] so that one vehicle set shuttles on it ("line-pure" circulation). [fetched] — [Pätzold et al. 2017](https://drops.dagstuhl.de/storage/01oasics/oasics-vol059_atmos2017/OASIcs.ATMOS.2017.17/OASIcs.ATMOS.2017.17.pdf). Integrated solving "is computationally out of scope", so iterative approaches are used. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)

### Inferences
- Defensible generator bounds, all derived from model forms rather than from published "standard" values:
  - Detour factor ≤ about 1.2–1.5 against the shortest path between termini.
  - Number of stations per line on the order of √(network nodes).
  - Lines per edge ≤ an upper bound from track capacity, e.g. double track carries more than single track.
  - Line duration chosen so that 2·(dur + turnaround) is close to a multiple of the period T.
- A single long service fails three model tests: the cost model, because it overserves low-load edges; the duration window; and robustness.

### Gaps
- **I found no reliable published quantitative maximum line length** (km or hours) used in line planning models. The literature uses relative limits (detour factor, edge count, duration mod period).
- I found no fetched study that directly measures punctuality against line length.
- Crew-duty limits as a driver of line length are not covered in the fetched sources.

---

## 5. Setting frequencies and how many lines share an edge

### Takeaway
Route OD demand on shortest paths to get the edge load d_e. Then the lower bound is f_min_e = ⌈d_e / vehicle capacity⌉, the upper bound comes from infrastructure, and the lines covering e must have frequencies summing into [f_min_e, f_max_e]. Frequencies are drawn from small discrete sets (e.g. {1,2} or {1,2,3,4} per hour in Dutch instances), often multiples of a system frequency or divisors of the period. Practitioner transit planning sets frequency from the maximum-load point divided by desired occupancy (Ceder).

### Cited Findings
- **Edge frequency constraint.** L_a ≤ Σ_{l∋a} f_l ≤ U_a, with L_a = ⌈d_a/C⌉. This is "the minimum vehicles per period so all passengers can use shortest paths". [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1)
- **System frequency.** "all frequencies should be multiples of a (given) system frequency", f_l = i·α_l (Friedrich et al. 2018a). Recommended frequency sets are divisors of T (integer headways) or powers of a base. Transfers between f=2 and f=4 can be timed twice per hour; f=2 with f=3 allows at most one short transfer. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1). LinTim implements this as `lc_common_frequency_divisor`. [fetched] — [LinTim documentation §3.3.1](https://kluedo.ub.rptu.de/files/6627/documentation.pdf)
- **Dutch frequency/carriage sets.** IC/IR instances used frequencies {1,2} per hour and 3–15 carriages. "AR" (all trains) instances used {1,2,3,4} per hour. Goossens et al. solved all instances to within a 0–2.7% gap. [fetched] — [Pfetsch lecture notes Table 4.2](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Square-root rule.** Mohring (1972): "the frequency should be proportional to the square root of the number of passengers". [fetched] — [Schmidt & Schöbel 2024 §5.4](https://arxiv.org/html/2405.10074v1)
- **Fixed costs discourage low frequencies.** Fixed costs reduce the number of lines and "the likelihood of low frequencies". [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Ceder's methods.**
  - Point-check (max load): frequency = passenger load at the maximum-load point ÷ desired occupancy.
  - Ride-check (load profile): frequency = average or restricted-average load ÷ desired occupancy, where average load = area under the load profile (pass-km) ÷ route length.
  - Frequencies are also bounded by policy headways that vary by time of day and route type.

  [snippet] — [Ceder, Public Transit Planning and Operation (TOC/summary via search)](https://typeset.io/pdf/public-transit-planning-and-operation-1dx8ydziii.pdf); [MIT 1.258J lecture 12](https://ocw.mit.edu/courses/1-258j-public-transportation-systems-spring-2017/dcc9ef83281e06ee934b290488621f90_MIT1_258JS17_lec12.pdf)
- **Frequency-combination infeasibility.** Lines sharing a bottleneck can be timetable-infeasible because of their frequency combination alone. [fetched] — [Burggraeve et al.](https://lirias.kuleuven.be/retrieve/fcd3c3fa-5901-4824-bf4c-1d240d33e70e)

### Inferences
- Lines per edge is not a fixed number in theory. It emerges from ⌈load/capacity⌉ split across lines with frequencies from a small set (1, 2, 4 per hour).
- For a generator:
  1. Compute edge load from a gravity OD.
  2. Set f_min = ⌈load / train capacity⌉, clamped to at least 1 on any edge that must be served.
  3. Set f_max from track type (single vs double).
  4. Lay lines so that the sum of their frequencies on each edge meets f_min.
  - Busy trunk edges naturally end up shared by 2–4 lines. Branches carry one.

### Gaps
- Per-track-type capacity values (trains/hour on single vs double track) were not covered in the fetched line-planning texts.

---

## 6. Multi-level systems (IC / IR / regional), system split, stop patterns

### Takeaway
Classic railway line planning (Dutch and German) is done per **train type** (halting pattern): Intercity stops only at major stations, Interregional at more, Regional at all. The **system split** first assigns passengers to the type levels before any lines exist: they board the fastest level as early as possible and leave it as late as possible. This fixes the load per edge per level, and each level is then line-planned separately or jointly (Goossens et al. 2006 multi-type). Stop patterns can also be optimised as a skip-stop problem on fixed lines.

### Cited Findings
- **System split definition.** Its "starting point is a classification of the links of a transportation system into levels of different speed, as common in railway systems. Assuming that travelers are likely to change to fast levels as early and leave them as late as possible, the passengers are distributed onto several paths in the system, using Kirchhoff-like rules at the transit points, before any lines are known. This fixes the passenger flow on each individual link". [fetched] — [Pfetsch lecture notes §4.1.1](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Separate instances per type.** The Dutch SP98IR, SP98IC and SP97IC instances are separate interregional and intercity instances. The IC networks have about 40 nodes and 46–52 edges; the "all trains" networks have 118–141 nodes. So the IC level runs on a much smaller station graph: only IC stops become nodes. [fetched] — [Pfetsch lecture notes Table 4.2](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)
- **Multi-type models.** Goossens, van Hoesel & Kroon (EJOR 168, 2006) extend single-type cost models to solve multiple train types (Regional, Interregional, Intercity halting patterns) at the same time. Feasible frequencies and carriage numbers depend on the type. [snippet] — [IDEAS/RePEc abstract](https://ideas.repec.org/a/eee/ejores/v168y2006i2p403-424.html); [Maastricht repository](https://cris.maastrichtuniversity.nl/ws/files/72469267/hoesel_2006_on_solving_multi_type_railway.pdf)
- **Fast and slow lines.** In multi-type planning (with station classification decided during line planning in some models), "Using fast lines shortens the travel time of a lot of passengers and the slow lines assure a service in every station". [fetched] — [Burggraeve et al.](https://lirias.kuleuven.be/retrieve/fcd3c3fa-5901-4824-bf4c-1d240d33e70e)
- **Skip-stop problem.** "the lines are given and fixed. The decision to be made is to determine their stops". "For every station that is not visited by both lines, driving time is saved". The saved time "can be used to increase frequency". [fetched] — [Schmidt & Schöbel 2024 §5.1](https://arxiv.org/html/2405.10074v1)
- **System split in mode-choice terms.** Many models assume a precomputed system split, in which the OD inputs are the transit share and full coverage is required. [fetched] — [Schmidt & Schöbel 2024](https://arxiv.org/html/2405.10074v1). (The survey uses "system split" for mode share as well as for the rail-level assignment above.)
- **Separate graphs per mode.** Multi-modal line planning uses a separate subgraph and terminal set per mode, e.g. tram/bus/ferry in Potsdam. [fetched] — [Pfetsch lecture notes](https://www.zib.de/borndoerfer/Homepage/Documents/IPOV-WS06-LinePlanning.pdf)

### Inferences
- Generator recipe:
  1. Classify stations into tiers by city size or importance.
  2. Contract the track graph to IC-tier stations. Edges become IC "links" along the track.
  3. Run system split: route OD on the fastest tier available, boarding early and alighting late.
  4. Line-plan IC services between IC terminals, then regional services on the full graph for the remaining (local) loads, with every station served by at least one stopping service.
- Regional lines are typically shorter, end at tier hubs, and run at higher frequency on dense segments. IC lines are long, few, and run 1–2 per hour (per the Dutch frequency sets).

### Gaps
- I could not read the full Goossens et al. 2006 paper (PDF font encoding) or locate German-language practitioner material on "Systemsplit" or ITF (Integraler Taktfahrplan) beyond these academic descriptions.
- No fetched source gives a rule for how many tiers to use, or for population thresholds per tier.
