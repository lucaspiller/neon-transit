# Notes for agents

## Debugging traffic and movement on a test map

Full cities are slow to run and hard to read. For cars, buses, trams and walkers, start on a small hand-built test map instead.

- **The maps:** `TEST_MAPS` in `packages/sim/src/test-maps.ts`, built with `tinyCity` from `packages/sim/src/test-city.ts`. `grid` is four streets by three with an avenue, a boulevard and a 4 m stub. Add a map there when a bug needs a layout the others don't have (a merge, a roundabout, a tram line).
- **The town, for everything else small:** `town` (`packages/sim/src/town-map.ts`) is a 1.3 km town of 7 by 5 blocks: houses, a park, downtown, industrial yards, every street kind. Nearly every street takes a bus depot and the yards take tram depots, so it's the map for trying the line, stop, depot and track tools and for quick screenshots (`/?map=town`, `yarn shot city --map town`). It starts empty; `townLines` is the same town with a bus line and a tram loop already running (`TEST_MAP_SETUP`). Keep the full city (`?seed=42`) for performance and final checks. Don't reach for `saves/demo.json`: saves aren't in git and go stale; make one with `yarn new-save` when you really need a save.
- **Watching one in the game:** `yarn dev`, then open `/?map=grid&time=07:30` (the 3D city is the default; add `&mode=map` for the 2D map). Add `&population=N` to change the crowd (default `TEST_MAP_POPULATION`). It loads in about a second.
- **`time=` is for small maps only:** it simulates every tick from midnight before anything is drawn, with nothing on screen but "Laying track…". On a test map that takes a second; on a full city later hours take minutes. A full city (`/` is seed 42, or `?seed=N`) already opens at 04:00, run there behind the loading screen in about 5 s; leave `time=` off (`&night=1` for night).
- **Without the game:** `yarn probe --map grid --hour 8.5 --edges 0,1,2` runs the map to 08:30 and lists every car on those streets (road numbers; each has two directions). Without `--map` it runs a full city (`--seed`, default 42).
- **In tests:** `new Simulation(TEST_MAPS.grid(), undefined, { population: TEST_MAP_POPULATION })`. It runs fast enough to check behaviour over a simulated morning. For traffic, `testMapOptions()` instead makes walking cost more, so most people drive (the game and `yarn probe` use it on test maps). Sim and drawing tests use a test map; `testCity(seed)` (a generated city) is for tests of the generator, or of meshes that need real, messy geometry.
- **Tuning the look:** work on `nightAvenue` or another small test map (`yarn shot city --map nightAvenue`; they load in seconds) and use seed 42 only for the final check. For that, `yarn shot city --seed 42 --poses poses.json` draws many cameras from one load, and `--compare <other worktree>` puts before and after side by side; `poseLooking()` in `packages/shot/src/poses.ts` writes a pose without guessing coordinates.

## Building a new building

Walls, windows, roofs, frontages, levels of detail and how to check them are in "Building a new building" in `docs/art/style.md`. Reuse the shared facade and roof-cover code (`packages/assets/src/facade-*.ts`, `roof-cover.ts`); don't fork it. The depot is the worked example.

## Trying the tools with a play script

To check a tool, panel or flow (draw a line, place a stop or depot, buy buses) the way a player would, write a play script and run it on the town:

```
yarn shot play --map town saves/plays/town-line.play --out shots/my-check
```

- **Copy `saves/plays/town-line.play`** to start. The step list is in the comment at the top of `packages/shot/src/play.ts`. Coordinates are map metres, and `yarn shot play --map town` with a single `shot` step shows you the map.
- **Put every check in one script.** Each run pays about 3 s to start the browser and load the page, and most of the rest goes on building the 3D scene the first time a `mode city` step runs. Adding shots to a script costs little; running another script costs all of that again.
- **Read the output, not only the pictures.** After each shot it prints a line with the clock, money, stops, lines and riders, and at the end every line and depot. Most checks need just that.
- **Stay in the 2D map unless the 3D view is what you're checking.** The map draws at once. In the city, the play draws the coarsest level of detail, which is enough for tools, panels and layout; add `--detail full` only when the look matters.
- **Don't add `sleep` before shots.** Each shot waits for the page and for detail. Use `until 08:00` or `wait 30m` to move game time on; on the town that takes about a second.
- **Start on `townLines`** to skip building the network first (it has a bus line and a tram loop). Use a save or `--seed 42` only when the check needs a particular place in the full city. It takes 4 to 5 times as long.

## Measuring frame cost

`yarn shot city --seed 42 --poses poses.json --size 1600x1000 --measure 600 --out DIR` times each pose two ways, and
`timings.json` and the printed table give both:

- **Pipelined is the number to quote** (`PIPELINED` in the table, `pipelined.throughputMs` in `timings.json`). It
  draws on `requestAnimationFrame` the way the game's loop does, the CPU never waiting for the GPU, then waits for the
  queue to drain; the ms per frame is whichever of CPU and GPU is slower. Its `cpuMs` and `gapMs` are the breakdown.
- **Synced is a breakdown, never the frame cost.** It waits for the GPU after every frame, so it adds CPU and GPU time
  and lets the GPU clock down between frames. It read +8 ms for the daytime shadows where the game paid about +1 ms.
  Use it for the CPU-to-GPU split and the draw counts, not for a verdict.
- The game's own debug panel ("frame") is the third check: open the page without `hud=0`, untick "Limit to 60 fps",
  and read it; it agrees with the pipelined number.
- Count the CPU→GPU traffic when frame time moves and GPU time doesn't: a `GPUQueue.writeBuffer` wrapper showed
  three re-uploading whole uniform and dynamic buffers in every pass. Three keeps an `InstancedMesh` of up to 1024
  instances in a uniform buffer and writes all of it on every draw; use `instancedMesh()` (`render-3d/src/instanced.ts`)
  for groups that rarely change. `DynamicDrawUsage` buffers are also uploaded whole in every pass that draws them:
  leave them static and set `needsUpdate` when they change.

## Generated cities are not fixed

The pinned city hashes (`packages/citygen/src/pinned-cities.ts`) and the goldens are there to catch
changes nobody meant to make, not to freeze the cities. When a change to generation, Road Lab or
anything they use makes for different cities, that is expected: update the pins and goldens in the
same branch, say why in the commit, and check the new cities still pass `validateCity`. Don't
twist a design, or give up a simpler one, just to keep the same hashes.
