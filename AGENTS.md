# Notes for agents

## Debugging traffic and movement on a test map

Full cities are slow to run and hard to read. For cars, buses, trams and walkers, start on a small hand-built test map instead.

- **The maps:** `TEST_MAPS` in `packages/sim/src/test-maps.ts`, built with `tinyCity` from `packages/sim/src/test-city.ts`. `grid` is four streets by three with an avenue, a boulevard and a 4 m stub. Add a map there when a bug needs a layout the others don't have (a merge, a roundabout, a tram line).
- **The town, for everything else small:** `town` (`packages/sim/src/town-map.ts`) is a 1.3 km town of 7 by 5 blocks: houses, a park, downtown, industrial yards, every street kind. Nearly every street takes a bus depot and the yards take tram depots, so it's the map for trying the line, stop, depot and track tools and for quick screenshots (`/?map=town`, `yarn shot city --map town`). It starts empty; `townLines` is the same town with a bus line and a tram loop already running (`TEST_MAP_SETUP`). `yarn shot play` draws the 3D city at its coarsest level of detail, which is enough for tools, panels and layout; add `--detail full` when the look matters. Its shots wait for detail themselves, so scripts don't need a `sleep` before them. Keep the full city (`?seed=42`) for performance and final checks. Don't reach for `saves/demo.json`: saves aren't in git and go stale; make one with `yarn new-save` when you really need a save.
- **Watching one in the game:** `yarn dev`, then open `/?map=grid&time=07:30` (the 3D city is the default; add `&mode=map` for the 2D map). Add `&population=N` to change the crowd (default `TEST_MAP_POPULATION`). It loads in about a second.
- **`time=` is for small maps only:** it simulates every tick from midnight before anything is drawn, with nothing on screen but "Laying track…". On a test map that takes a second; on a full city later hours take minutes. A full city (`/` is seed 42, or `?seed=N`) already opens at 04:00, run there behind the loading screen in about 5 s; leave `time=` off (`&night=1` for night).
- **Without the game:** `yarn probe --map grid --hour 8.5 --edges 0,1,2` runs the map to 08:30 and lists every car on those streets (road numbers; each has two directions). Without `--map` it runs a full city (`--seed`, default 42).
- **In tests:** `new Simulation(TEST_MAPS.grid(), undefined, { population: TEST_MAP_POPULATION })`. It runs fast enough to check behaviour over a simulated morning. For traffic, `testMapOptions()` instead makes walking cost more, so most people drive (the game and `yarn probe` use it on test maps). Sim and drawing tests use a test map; `testCity(seed)` (a generated city) is for tests of the generator, or of meshes that need real, messy geometry.
- **Tuning the look:** work on `nightAvenue` or another small test map (`yarn shot city --map nightAvenue`; they load in seconds) and use seed 42 only for the final check. For that, `yarn shot city --seed 42 --poses poses.json` draws many cameras from one load, and `--compare <other worktree>` puts before and after side by side; `poseLooking()` in `packages/shot/src/poses.ts` writes a pose without guessing coordinates.

## Generated cities are not fixed

The pinned city hashes (`packages/citygen/src/pinned-cities.ts`) and the goldens are there to catch
changes nobody meant to make, not to freeze the cities. When a change to generation, Road Lab or
anything they use makes for different cities, that is expected: update the pins and goldens in the
same branch, say why in the commit, and check the new cities still pass `validateCity`. Don't
twist a design, or give up a simpler one, just to keep the same hashes.
