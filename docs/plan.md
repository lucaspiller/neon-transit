# Neon Transit: plan for v1

Neon Transit is a bus network game set in a procedurally generated cyberpunk city. You can't touch the city, you only build the transport on top of it, and the game scores you on how well people get around. This plan covers what v1 is, how the pieces fit together, and the order I'd build them in.

Two ideas drive the design. Everything visual is code that an agent can read, render, look at and improve (the pipeline from `docs/local/asset-pipeline-idea.md`, cut down to what one game needs). And the simulation runs without a window, so the same agent loop that tunes a building generator can also tune game balance.

Worth knowing up front: the repo is empty. The stack is the one decision still open, see the bottom.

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
- **Mode** is the cheapest of walk, bus or car, using a generalised cost: walk time, expected wait, ride time, a penalty per transfer. Walking uphill costs more, which makes hilltop districts good bus territory.

Passenger routing uses a frequency-based graph of stops and lines, recomputed when you change the network. No timetables in v1.

## Buses

The transit toolset is small on purpose, and each part earns its place by creating a decision.

- **Stops** snap to street edges. Catchment radius is shown while placing.
- **Lines** are drawn stop to stop. The path follows streets automatically and you can drag it onto a different street. Loop or there-and-back.
- **Vehicles** come in 3 sizes: a minibus (cheap, nimble, small), a standard bus, an articulated bus (huge, slow to board, can't turn on narrow old-town streets). All of them slow down on climbs, the big ones most.
- **Per line** you set the bus count and the fare. Headway follows from bus count and round-trip time.
- **Depots** are a single upgradeable building in v1. They cap your fleet size. No depot routing.

Bunching, dwell time at busy stops and congestion all come out of the simulation. They're the problems the dispatcher abilities exist to solve.

## The asset pipeline

This is the idea doc, scoped to one game. Every asset is Rust source that produces geometry and materials. A CLI compiles and renders them headlessly, and the agent looks at the pictures and iterates.

### Layers

| Layer | What it holds |
| --- | --- |
| Geometry kit | Primitives, bevels, extrusion of 2D shapes, revolve, sweep along a curve, loft, polygon inset and offset, noise deformation |
| Material kit | Noise, Voronoi, warping, ramps, tiling patterns, grime and edge-wear masks. Outputs base colour, normal, roughness, metallic, emissive |
| Components | Windows, doors, shopfronts, signs, AC units, vents, pipes, antennas, awnings, wheels, light fittings |
| Generators | Buildings by archetype, buses, cars, bus stops, street furniture, billboards, bridges |
| Compiler | Content-addressed cache, LODs, texture arrays, binary bundles |

SDF modelling, L-systems, skeletal animation and boolean ops are left out. A night-time city seen from above doesn't need them, and each is a week of work.

### 2 kinds of asset

Lots are irregular, so buildings can't be a fixed set of meshes dropped onto a grid.

- **Kit assets** (buses, cars, stops, props, signs) compile ahead of time into bundles and get instanced.
- **Fitted assets** (buildings, bridges, road surfaces) are generated when a city loads. The generator takes a footprint polygon, a height, a district style and a land-use mix. The baked city is cached on disk by seed, so the second load is instant.

Both kinds use the same kits and the same materials.

### The feedback loop

The `shot` CLI is the part that makes this agentic. It renders to PNG with no window:

- a turntable of one asset
- a contact sheet of N seeds of one generator
- debug views: wireframe, normals, depth, albedo only, emissive only
- a city from fixed camera presets (overview, district, street)
- a 2D map of a generated city, with land-use and demand overlays
- a frame timing breakdown

The loop for a new asset: write a brief, write the generator, render a contact sheet, critique it against the style bible, revise, repeat up to a fixed number of rounds, then show you the sheet for a yes or no. Approved sheets are committed as reference images, so a later change to a shared component that wrecks 30 buildings shows up as a diff.

The style bible lives at `docs/art/style.md`: palette, emissive budgets, silhouette rules, what "too clean" and "too noisy" look like. It's the thing the agent critiques against, so it gets written before the first generator.

## The renderer

The setting does a lot of the work. Night, fog and glowing signs hide simple geometry, so the budget goes on lighting and post-processing.

- Deferred shading. Cheap for hundreds of small neon lights, and the G-buffer gives the agent its debug views for free.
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

Camera: pan, orbit and zoom from whole-city down to a few buildings. Target is 60 fps at 1440p on the M3 Pro, and the RTX 3060.

## Code layout

A Rust workspace, with the simulation and the generators kept free of any rendering dependency.

| Crate | Job |
| --- | --- |
| `core` | Maths, seeded RNG, ids |
| `geom` | Geometry kit |
| `mat` | Material kit |
| `assets` | Components and generators |
| `bake` | Asset compiler and cache |
| `render` | wgpu renderer, WGSL shaders |
| `citygen` | Land, streets, lots, land use |
| `sim` | Citizens, trips, traffic, buses, economy. Fixed tick, deterministic |
| `game` | Window, input, UI (egui, themed), audio |
| `shot` | Headless CLI for renders, maps and sim runs |

`sim` being headless and deterministic buys 2 things: replays and saves are small (seed plus player actions), and a bot can play 5 days with a scripted network and print metrics. That's the balance-tuning version of the contact sheet.

## Milestones

Each one ends with something you can look at or play.

| # | Milestone | Done when |
| --- | --- | --- |
| 0 | **Foundations.** Workspace, window, HDR and bloom, instancing, `shot` rendering a test scene | The agent can render a PNG and read it back |
| 1 | **Pipeline v0.** Geometry and material kits, compiler cache, turntable and contact sheet, style bible. First assets: 3 building archetypes, a bus, a stop, a street lamp | You approve the first contact sheets |
| 2 | **City.** Generation stages 1 to 6 on the 2D map, then the 3D city with fitted buildings | 20 seeds look like 20 different cities, and one flies at 60 fps |
| 3 | **People.** Citizens, trip chains, walking, shared cars and kerb parking, daily rhythm, demand overlays, headless metrics | Districts show rush-hour flows on the overlay without a single bus |
| 4 | **Buses.** Stops, line tool, vehicles, boarding, fares and costs | The loop is playable: build a line, watch it fill, make money |
| 5 | **Game.** Nightly report, upgrades, licences, Flow, patience, reputation, surges, abilities, sound | An hour of play keeps handing you new problems and new toys |
| 6 | **Polish.** Wet streets, fog pass, more building and prop variety, onboarding, save and load, bot-driven balance | Someone who isn't you can play 30 minutes unaided |

The asset library keeps growing through milestones 2 to 6. Milestone 1 only has to prove the loop.

## Risks

- **Fun shows up late.** Nothing is playable until milestone 4. If that worries you, milestones 3 and 4 can run on the 2D map straight after milestone 0, with the 3D work following. I'd keep the order above because the pipeline is the newest and least certain part.
- **Rust compile times slow the agent loop.** Each look-revise cycle pays a rebuild. Generators sit in their own crate and dependencies build optimised once, which should keep a cycle under 10 seconds. I haven't measured this yet.
- **Organic streets are the hard part of generation.** Growth-based street generation gives good results but messy graphs (slivers, near-duplicate junctions, acute corners). Budget real time for cleanup in milestone 2.
- **Hills touch everything.** Street gradients, building bases, bridges, bus speed, walking cost and the camera all have to handle slope. Generation stays 2.5D (no tunnels, no overpasses besides bridges) to keep this contained.
- **Agent count.** 25,000 citizens with pathfinding is fine if trips are routed once at departure and cached per origin and destination pair. Per-tick routing would sink it.
- **Agent taste.** A model judging its own screenshots drifts toward "fine". The style bible and your approval on contact sheets are the check.

## Decisions

Settled: open-ended campaign with arcade mechanics and no fail state, permanent night, real elevation, shared cars, European street patterns.

Still open:

**Stack.** The requirement is portable and fast. 3 real candidates:

| | Rust, own renderer on wgpu | Godot 4 with the simulation in Rust | Bevy |
| --- | --- | --- | --- |
| Platforms | macOS, Windows, Linux, Steam Deck, and the browser through WebGPU | Desktop, Steam Deck, mobile. Browser export is limited to the simpler renderer | Same as wgpu |
| Speed | As fast as we make it | Renderer is fast. Game logic in GDScript is too slow for 25,000 citizens, so the simulation lives in a Rust extension | Fast |
| Good-looking frame | 2 to 3 weeks of renderer work first | Days. Clustered lights, glow, fog, reflections and ambient occlusion are built in | About a week |
| UI and audio | We bring our own (egui is functional, plain) | Strong built-in UI toolkit and audio | Weak UI |
| Agent loop | Headless render to PNG is a few lines | Rendering needs a real window, and scenes and settings live in editor files | Headless works, API changes every release |

I still lean Rust with our own renderer, with one hedge built into the layout: `citygen`, `sim`, `geom`, `mat` and `assets` have no rendering dependency, so they'd plug into Godot as an extension if our renderer turns into a time sink. See the chat for the longer argument.
