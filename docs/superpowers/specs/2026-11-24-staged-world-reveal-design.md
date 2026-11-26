# Staged world reveal — design (2026-11-24)

Approved by the owner in conversation, 2026-11-24.

## Why

Generation is 3–7× faster than it was, with the same worlds, but the heavy templates still take
16–30 s (mediterranean, peninsula, isthmus) because the rail planner makes a few dozen very large
searches in each of its rounds. Everything before rail is ready in about 2–7 s on every template.
The owner wants the map on screen in about 10 s or less on every template.

## What the owner sees

- The map appears as soon as terrain, settlements, roads and sea lanes are ready. It can be panned,
  zoomed and inspected at once.
- Rail, airships and teleport (which follow rail) are added when the rail planner finishes. The
  camera does not move. Some roads change surface at that moment (trails made cart roads for
  stations, roads paved to keep up with rail) and towns gain stations and skyports.
- While rail is being planned an icon-only indicator shows it (words only in `aria-label` and
  `title`), and Regenerate and the controls that change the world wait.
- Reloading a saved session works the same way.

## Goals, non-goals, anti-goals

- Goal: the finished world is byte for byte what generation gives today, on every template.
- Goal: the map stays responsive (tiles, hover, click) while rail is planned.
- Non-goal: making the rail planner itself faster (done separately), or planning it on several
  cores (a later option the owner is open to, with a service worker for cross-origin isolation, only
  if it is proved to work).
- Anti-goal: a map that looks finished but silently lacks rail. The indicator must be visible until
  the world is complete, and tests must be able to tell "map shown" from "world complete".

## Approaches

1. **Roads first, rail on a second worker (chosen).** The generator already builds roads and sea
   lanes first and adds rail, airships and teleport in one later step that the tests hold to "the
   same world as a fresh generation" (`rebuildTransportNetworks(state, 'rail')`). The world worker
   generates up to roads, builds tiles and shows the map, then hands a copy of the world to a second
   worker that plans the transport networks and hands the finished world back. The world worker
   swaps it in and rebuilds the tiles. The first worker never blocks, so tiles and hit tests keep
   being served.
2. Roads first, rail in the same worker. Simpler, but the worker cannot serve tiles or hit tests
   for the 10–25 s the planner runs, so panning shows holes. Rejected.
3. Hide the roads that rail will change until rail is done. Avoids roads changing surface, but they
   are not known until rail is planned, so it delays the map. Rejected.

## How (decided)

- Generator: `generateWorld` takes a hook option to stop before the transport networks; a new
  function completes them. Completing gives exactly the world a one-go generation gives (checked by
  hashing 23 worlds both ways).
- Worker protocol: the `generated` reply says whether the world is complete; a second `generated`
  reply follows when it is. A restore replay step (`deferBuild`) is never staged: edits need the
  finished world.
- Edits (resize, climate, rotate, regenerate) are not sent while the world is incomplete; the
  store holds them back and the controls show as waiting.
- `world-summary`'s `data-settlements` is set only when the world is complete, so "the world is
  ready" keeps meaning what it means today for tests and for anything reading it; a separate
  attribute says the map is shown.
- Where a second worker cannot be made, rail is planned in the world worker as today (map late, but
  correct).

## Left to the builder

- The indicator's exact place and icon (Material Symbols subset already in the app; add the icon
  to the subset list if needed).
- Loading-bar stage weights for the split stage.
