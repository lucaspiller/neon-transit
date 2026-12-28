# Neon Transit: plan for v1

Neon Transit is a bus network game set in a procedurally generated cyberpunk city. You can't touch the city, you only build the transport on top of it, and the game scores you on how well people get around. This plan covers what v1 is, how the pieces fit together, and the order I'd build them in.

Two ideas drive the design. Everything visual is code that an agent can read, render, look at and improve (the pipeline from `docs/local/asset-pipeline-idea.md`, cut down to what one game needs). And the simulation runs without a window, so the same agent loop that tunes a building generator can also tune game balance.

Worth knowing up front: the repo is empty. The game comes first on a 2D map, and the 3D city is built alongside it once there's something to play.

## What v1 is

One city per save, generated from a seed, on hilly terrain. One vehicle type (buses, in 3 sizes). Citizens who live somewhere, work somewhere, shop and go out. An open-ended campaign: you play a city for as long as you like, and the arcade mechanics supply the pressure and the rewards.

Out of v1: trams, metros, building or editing the city, scenarios with win conditions, a day and night cycle (it's always night), multiplayer, mod support.

## The game

### Core loop

You place stops on streets, draw lines through them, and put buses on the lines. Citizens decide for each trip whether your network beats walking or driving. Fares come in, running costs go out, and you reinvest.

The twist that makes it a network puzzle: everyone you fail to serve drives, and cars are traffic. A bad network slows its own buses down. A good one clears the streets and gets faster.

### Cars

Cars are simplified so they produce traffic and parking pressure without an ownership model.

- A car belongs to someone only while they're driving it. Parked, anyone can take it.
- Cars park on the street. Each street edge has a number of kerb spaces, fewer in the old core.
- A driver takes a parked car near their origin. If there isn't one within a short walk, one spawns at the kerb.
- At the destination they park in a free space nearby. If there isn't one, the car despawns on arrival.

The spawn and despawn rules keep the car count self-balancing, and nobody circles for parking.

### Arcade layer

A pure simulation lets you sit and watch. These mechanics give you something to do with your hands and a reason to care about the next 60 seconds.

- **Nightly report.** Each in-game day (about 10 real minutes at 1x) ends with a report card: ridership, punctuality, profit, a star rating. It's a rhythm and a scoreboard, and the game carries on whatever the score.
- **Upgrades.** Ridership milestones let you pick 1 of 3 upgrades (a new bus model, cheaper stops, a bigger depot, signal priority on one avenue...).
- **District licences.** You start licensed for one district. Hitting ridership targets opens the neighbours. This gives the early game a small, readable problem and the late game a sprawling one.
- **Flow meter.** On-time deliveries build a city-wide multiplier on fare income. Stranded passengers drain it. The city reacts visibly: signage pulses harder and the soundtrack layers up as Flow climbs.
- **Patience.** Every waiting passenger has a visible patience ring. When it runs out they storm off and drive instead, which costs reputation and adds a car to the road. Low reputation makes citizens less willing to try the bus, so a neglected network loses riders and income. You can always recover.
- **Daily rhythm.** Demand changes through the day on a fixed pattern you can learn and plan for: the morning commute, the lunch run to the shops, school and shift changes, the evening commute, the night out, the last bus home. Each has its own origins and destinations, so a network tuned for 08:00 is wrong at 23:00.
- **Surges.** Timed events with a countdown: a concert letting out, a stadium match, a blackout closing an avenue, acid rain that doubles demand. Each one is a small contract with a reward.
- **Dispatcher abilities.** 3 cooldown-based powers you trigger by hand: Green Wave (one line gets signal priority for 30 seconds), Express (a temporary extra bus on a line), Hold (freeze a bunched bus to restore spacing).

There's no fail state and no end. Money can go negative up to a credit limit, after which you can't buy until you're back in the black. Scenarios with win conditions can come later on top of the same systems.

### Time and speed

The clock runs a 24 hour day and drives the daily rhythm above. The sky stays dark throughout; what changes is which windows are lit and where the crowds are. Pause, 1x, 2x, 4x. Building while paused is allowed.

## The city

### Generation

The city is built in layers, each one reading the output of the one before. Everything is deterministic from the seed.

1. **Land and water.** A heightfield with real hills, ridges and a valley or 2, plus a coastline or a river (sometimes both). Slopes too steep to build on stay as cliffs and parkland. Water and ridges matter for gameplay because bridges and passes are chokepoints.
2. **Growth centres.** 1 old core and 2 to 5 later centres, placed with spacing rules. Each centre has an age and a street style.
3. **Arterials.** Roads between centres that follow valleys and the coast, climb hills along the contours, and cross water at sensible places.
4. **Streets.** Streets grow outward from the centres the way a European city did, with no grid anywhere. The old core is a tangle of narrow lanes around a few squares. A ring boulevard marks where the walls stood. Beyond it, radial avenues fan out and later quarters fill the wedges between them with bent, uneven streets. On hills, streets follow the contours and link with short steep connectors and stairs.
5. **Blocks and lots.** Faces of the street graph become blocks, and no 2 are the same shape. Blocks are built up around their edges with courtyards inside, and split into narrow lots with frontage on a street. Lots are irregular polygons, and buildings are fitted to them. Some blocks stay open as squares, markets and parks.
6. **Land use.** See below.
7. **Buildings and props.** Each lot gets a building from the generator library, sized by density and styled by district.

Target size for v1: roughly 3 by 3 km, 2,500 to 4,000 lots, 15,000 to 25,000 citizens.

I'd build stages 1 to 6 with a 2D map renderer first (PNG out). It's the fastest way to judge whether cities feel organic, and a contact sheet of 20 seeds tells you more than flying around one.

### Land use that clusters on its own

Each lot holds capacity for 4 uses: homes, jobs, retail and leisure. Most lots are mixed. A tenement has flats upstairs and a noodle bar downstairs.

Districts come from an agglomeration pass, with no zoning map painted first:

1. Score every lot for accessibility (how central it is in the street graph, how much through-movement passes it, distance to water and parks).
2. Hand out a base layer: homes everywhere scaled by density, and a corner shop on a share of residential lots. This guarantees local errands stay local.
3. Iterate. Offices move toward central lots and toward other offices. Retail moves toward footfall and other retail, up to a saturation point. Leisure moves toward water, parks and retail. Industry goes to the edges near arterials, and homes back away from it.

After a few rounds you get a business district, a shopping street or 2, a nightlife strip by the water, and corner shops everywhere else. The generator then names the districts and gives each a signage palette.

Use is readable from the air: warm amber windows for homes, cyan for offices, magenta for retail, acid green for leisure. That's the art direction doing the job of a zoning overlay.

### Citizens and trips

Every citizen is a persistent agent with a home and (mostly) a job. Their day is a chain of trips: home, work, maybe a shop or a bar, home.

- **Work** is picked once at generation with a gravity model, so most people work fairly near home and some commute across town.
- **Retail and leisure** are picked per trip. Each errand has a type. "Daily goods" takes the nearest shop, almost always walkable. "Big shop" and "night out" weigh the size of a cluster against travel cost, so the retail district pulls from the whole city.
- **Route** is the cheapest door-to-door journey, and a journey can mix modes. See below.

### Journeys mix modes

v1 has 3 ways to move: walking, driving and buses. A journey is a chain of legs, and any leg can use any of them. Walk to a stop, ride, change to another line, walk the last 200 metres. Or drive to a stop on the edge of town, park, and take the bus into the old core where there's nowhere to leave a car.

One router plans all of it. It searches a single graph with a walking layer, a driving layer and a transit layer, joined where you can change between them: at stops, and at any kerb with a parked car or a free space. Cost is generalised time: walking (more uphill), waiting, riding, driving in current traffic, a penalty per change, the fare, and a parking penalty where kerb space is scarce.

Park-and-ride falls out of this without a special rule. So does the reason to build a stop next to a big car park, or to run a feeder line up a hill nobody wants to climb.

Trams, metros and trains slot in later as more line types in the transit layer. The router doesn't change.

Bus legs use a frequency-based model (expected wait from headway), recomputed when you change the network. No timetables in v1.

## Buses

The transit toolset is small on purpose, and each part earns its place by creating a decision.

- **Stops** snap to street edges. Catchment radius is shown while placing.
- **Lines** are drawn stop to stop. The path follows streets automatically and you can drag it onto a different street. Loop or there-and-back.
- **Vehicles** come in 3 sizes: a minibus (cheap, nimble, small), a standard bus, an articulated bus (huge, slow to board, can't turn on narrow old-town streets). All of them slow down on climbs, the big ones most.
- **Per line** you set the bus count and the fare. Headway follows from bus count and round-trip time.
- **Depots** are a single upgradeable building in v1. They cap your fleet size. No depot routing.

Bunching, dwell time at busy stops and congestion all come out of the simulation. They're the problems the dispatcher abilities exist to solve.

## The asset pipeline

This is the idea doc, scoped to one game. Every asset is TypeScript source that produces geometry and materials. A CLI renders them in a browser with no visible window, and the agent looks at the pictures and iterates. Saving a generator hot-reloads it, so one look-and-revise cycle takes about a second.

### Layers

| Layer | What it holds |
| --- | --- |
| Geometry kit | Primitives, bevels, extrusion of 2D shapes, revolve, sweep along a curve, loft, polygon inset and offset, noise deformation |
| Material kit | Noise, Voronoi, warping, ramps, tiling patterns, grime and edge-wear masks, written as shader nodes and evaluated on the GPU. Outputs base colour, normal, roughness, metallic, emissive |
| Components | Windows, doors, shopfronts, signs, AC units, vents, pipes, antennas, awnings, wheels, light fittings |
| Generators | Buildings by archetype, buses, cars, bus stops, street furniture, billboards, bridges |
| Compiler | Content-addressed cache, LODs, texture arrays, binary bundles the game fetches |

SDF modelling, L-systems, skeletal animation and boolean ops are left out. A night-time city seen from above doesn't need them, and each is a week of work.

### 2 kinds of asset

Lots are irregular, so buildings can't be a fixed set of meshes dropped onto a grid.

- **Kit assets** (buses, cars, stops, props, signs) compile ahead of time into bundles and get instanced.
- **Fitted assets** (buildings, bridges, road surfaces) are generated when a city loads. The generator takes a footprint polygon, a height, a district style and a land-use mix. The baked city is cached on disk by seed, so the second load is instant.

Both kinds use the same kits and the same materials.

### The feedback loop

The `shot` CLI is the part that makes this agentic. It drives a headless Chrome through Playwright, opens a render page with the request in the URL, and saves a PNG:

- a turntable of one asset
- a contact sheet of N seeds of one generator
- debug views: wireframe, normals, depth, albedo only, emissive only
- a city from fixed camera presets (overview, district, street)
- a 2D map of a generated city, with land-use and demand overlays
- a frame timing breakdown

The loop for a new asset: write a brief, write the generator, render a contact sheet, critique it against the style bible, revise, repeat up to a fixed number of rounds, then show you the sheet for a yes or no. Approved sheets are committed as reference images, so a later change to a shared component that wrecks 30 buildings shows up as a diff.

The style bible lives at `docs/art/style.md`: palette, emissive budgets, silhouette rules, what "too clean" and "too noisy" look like. It's the thing the agent critiques against, so it gets written before the first generator.

## The renderer

There are 2 views of the same city. The 2D map comes first: glowing streets, land-use colours, contours, lines and vehicles on a dark ground, drawn with Three.js from straight above. It's the planning view and it stays. The 3D city is the showpiece, and the rest of this section is about that.

The setting does a lot of the work in 3D. Night, fog and glowing signs hide simple geometry, so the budget goes on lighting and post-processing.

- Three.js on its WebGPU renderer, with clustered lighting for hundreds of small neon lights. It ships the PBR, instancing and post-processing we'd otherwise write.
- Debug outputs (normals, depth, albedo, emissive) as switchable views for the agent.
- GPU instancing, frustum culling, 3 LOD levels.
- Emissive materials and a wide HDR bloom. This is 60% of the look.
- Instanced unshadowed point lights for signs and street lamps. One shadowed directional light for sky glow.
- Windows as a facade shader: per-window random on or off, colour by land use, lit share driven by time of day and occupancy.
- Height and distance fog with a colour gradient.
- Wet streets with screen-space reflections.
- SSAO, TAA, filmic tonemap, a colour grade LUT.
- Transit lines as glowing ribbons above the streets, in the line's colour.

- Terrain mesh with streets draped over it, retaining walls and stepped building bases on slopes. Hills give the skyline layers: lit towers on a ridge behind a dark valley.

Left for later: rain, volumetric light shafts, holograms, flying traffic, a full day and night cycle.

Camera: pan, orbit and zoom from whole-city down to a few buildings. Target is 60 fps at 1440p in Chrome on the M3 Pro and the RTX 3060.

## Code layout

Everything is TypeScript, with Three.js for drawing. No Rust. The parts are separate packages with narrow interfaces, so the simulation or the renderer can be rewritten in something faster later without touching the rest.

| Package | Job | May depend on |
| --- | --- | --- |
| `core` | Maths, seeded RNG, ids, shared data types | Nothing |
| `citygen` | Land, streets, lots, land use. Seed in, city data out | `core` |
| `sim` | Citizens, journeys, traffic, buses, economy. Fixed tick, deterministic | `core` |
| `geom`, `mat` | Geometry and material kits | `core` |
| `assets` | Components and generators | `geom`, `mat` |
| `render-map` | The 2D neon map view | `core`, Three.js |
| `render-3d` | The 3D city view | `core`, `assets`, Three.js |
| `game` | Input, tools, UI in HTML and CSS, audio | Everything above |
| `shot` | Headless renders and bot-played days | Everything above |

3 rules keep the boundaries real, and a lint check enforces them:

- **`citygen` and `sim` never import Three.js or touch the browser.** They run the same in a worker, in Node and in a test.
- **The simulation talks through 2 channels.** Commands go in (place stop, add bus). State comes out as flat typed arrays: positions, headings, loads, one array per field. A Rust or WebAssembly simulation later would fill the same arrays.
- **The 2 views read the same state and nothing else.** Neither holds game logic, so the map and the 3D view can coexist, and either can be replaced.

The simulation keeps its own data in typed arrays too (one array per field, indexed by citizen), which is what keeps 25,000 citizens affordable in JavaScript and makes a later port mechanical.

### Height is in the data from day one

The 2D map draws a flat picture, but the city underneath has full elevation. Every street node has a height, every street segment a gradient, and bridges sit on their own level above what they cross. Walking cost and bus speed use the gradient from the first playable build. The map shows hills with contour lines and shading. When the 3D view arrives it reads data that was always there.

### Rebuild and test times

| Change | What happens | Wait |
| --- | --- | --- |
| Anything in the game | Hot reload in the page | About 1 second |
| Simulation or city logic under test | `vitest`, in Node, no browser | Seconds |
| A bot plays 5 days | `shot` runs the simulation in Node and prints metrics | Seconds to a minute, unmeasured |
| Visual regression | `shot` re-renders the reference sheets and diffs them | Under a minute |

## Save, load and test tooling

Save and load exist from G0, because every test and every screenshot starts from one. Tooling that saves the agent repeating itself is part of each milestone's scope, on the same footing as the feature.

### Saves

A save is the seed, the log of player commands, and a snapshot of simulation state so loading doesn't replay hours of play. Saves are versioned JSON plus binary arrays, and they load the same in the browser and in Node.

A folder of named saves doubles as the test fixtures: `empty-city`, `one-line`, `rush-hour-gridlock`, `bunched-buses`, `late-game-network`. A bug report becomes a save file, and so does the regression test for it.

### Scripts

Each of these is one command with short, fixed-format output, so a check costs a few lines of reading instead of a session of clicking around.

| Command | What it does |
| --- | --- |
| `pnpm check` | Types, lint, boundary rules, unit tests. The thing to run before every commit |
| `pnpm sim <save> --hours 6` | Runs the simulation in Node from a save and prints a metrics table: ridership, mode share, average journey time, income, stranded passengers |
| `pnpm bot <seed> --days 5` | A scripted player builds a network and plays. Used for balance and for catching crashes in long runs |
| `pnpm shot map <save>` | PNG of the 2D map, with optional overlays and a time of day |
| `pnpm shot city <save> --view overview` | PNG of the 3D city from a named camera |
| `pnpm shot asset <name> --sheet 20` | Contact sheet or turntable of a generator |
| `pnpm shot play <save> <script>` | Drives the real game page: loads a save, replays scripted clicks and keys, screenshots named moments. For UI and tool testing |
| `pnpm golden` | Re-runs the reference saves and sheets, reports only what changed |

The game page takes the same inputs through its URL (`?save=one-line&time=08:00&speed=4&overlay=demand`), so a person and a script reach the same state the same way.

2 habits go with these. When the agent does something by hand twice, the third time it becomes a script. And determinism is tested from G0: the same save and the same commands must give the same state hash, in the browser and in Node, or none of the above can be trusted.

## Milestones

The game track gets to something playable as fast as possible, drawn on a 2D neon map. The 3D track starts once the city generator is producing good cities, and runs in parallel from there. Each milestone ends with something you can look at or play.

### Game track

| # | Milestone | Done when |
| --- | --- | --- |
| G0 | **Foundations.** Workspace, packages and their boundary lint, simulation in a worker, a map page, save and load, `shot` saving a PNG, the test scripts below | The agent can load a save, render a PNG and read it back with one command |
| G1 | **City on the map.** Terrain with hills and water, streets, blocks, lots, land use, district names | A contact sheet of 20 seeds looks like 20 different European cities |
| G2 | **People.** Citizens, trip chains, the multi-mode router, walking, shared cars and kerb parking, daily rhythm, demand overlays | You can watch the commute build and the roads clog with no buses at all |
| G3 | **Buses.** Stops, line tool, vehicles, boarding, fares and costs | The loop is playable: build a line, watch it fill, make money |
| G4 | **Arcade layer.** Nightly report, upgrades, licences, Flow, patience, reputation, surges, abilities, sound | An hour of play keeps handing you new problems and new toys |
| G5 | **Finish.** Onboarding, save slots and autosave in the UI, bot-driven balance | Someone who isn't you can play 30 minutes unaided |

The 2D map stays in the finished game as the planning view, so none of it is throwaway.

### 3D track

Starts after G1, when there are real cities to build on.

| # | Milestone | Done when |
| --- | --- | --- |
| V1 | **Pipeline v0.** Geometry and material kits, turntable and contact sheet in `shot`, style bible. First assets: 3 building archetypes, a bus, a stop, a street lamp | You approve the first contact sheets |
| V2 | **3D city.** Terrain mesh, draped streets, fitted buildings, bridges, night lighting, bloom, fog | A generated city flies at 60 fps and looks like the place |
| V3 | **3D game view.** Buses, cars and people moving, line ribbons, stop and line tools working in 3D, switch between map and city | You can play the whole game in either view |
| V4 | **Look.** Wet streets, more building and prop variety, district signage, weaker-device settings | Screenshots you'd want to show someone |

## Risks

- **JavaScript speed.** 25,000 citizens in typed arrays should be fine, and I haven't measured it. G2 includes a benchmark at full population. If it falls short, the first lever is fewer simulated citizens each standing for several people, and the second is porting `sim` behind its existing interface.
- **Three.js on weaker devices.** The 3D view gets quality settings (resolution scale, light count, post-processing off) in V4, and the 2D map is always available as the cheap view. Three.js falls back to WebGL where WebGPU is missing, with fewer effects.
- **Boundaries erode.** One convenient import of Three.js into `sim` and the port option is gone. The lint check from G0 is what stops that.
- **Organic streets are the hard part of generation.** Growth-based street generation gives good results but messy graphs (slivers, near-duplicate junctions, acute corners). Budget real time for cleanup in G1.
- **Hills touch everything.** Street gradients, building bases, bridges, bus speed, walking cost and the camera all have to handle slope. Generation stays 2.5D (no tunnels, no overpasses besides bridges) to keep this contained.
- **Agent count.** 25,000 citizens with pathfinding is fine if journeys are routed once at departure and cached between zones. Multi-mode routing makes each search dearer, so the cache matters more. Per-tick routing would sink it.
- **Agent taste.** A model judging its own screenshots drifts toward "fine". The style bible and your approval on contact sheets are the check.

## Decisions

Settled: open-ended campaign with arcade mechanics and no fail state, permanent night, real elevation, TypeScript and Three.js, 2D first, shared cars, journeys that mix walking, driving and buses, European street patterns.

**Stack.** TypeScript throughout, Three.js for rendering, running in the browser. Simulation, city generation and each view are separate packages behind narrow interfaces, so any one of them can be ported to something faster later.

Considered and dropped: a Rust core compiled to WebAssembly (a second language before we know we need it), Rust with our own renderer on wgpu, Godot with C# or a Rust core, Bevy.

**Tooling.** Save and load from the first milestone, and scripts for anything tested more than twice.

**Order.** Playable game on a 2D map first, 3D city built in parallel after the city generator works.
