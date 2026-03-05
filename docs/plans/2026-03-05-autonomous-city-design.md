# Neon Transit v0.2 — Autonomous City Life Design

**Goal:** Add living city simulation on top of v0.1's generated cityscape. People live, work, and play. Cars drive on roads with lane discipline, traffic lights, and organic congestion. The player observes via debug UI — no building tools yet.

## Population & Buildings

### Building types

Each generated building receives a type during city generation, driven by distance from centre plus noise, with mixed usage allowed:

- **Residential** (houses, apartments): predominant in outer rings
- **Commercial** (offices, factories): concentrated in the centre and industrial edges. Factories have logistics implications for cargo (future version)
- **Leisure** (entertainment, shops): scattered throughout, slightly denser near centre

Some buildings are tagged with multiple types where zones overlap.

### People

500–1000 simulated people. Each person is an ECS entity (struct data) with:

- Fixed **residence** (a residential building)
- Fixed **workplace** (a commercial building)
- **Activity state**: home, commuting, working, at-leisure, commuting-home
- Low probability per day-tick (~1–2%) of residence or workplace reassignment

### Schedule (hybrid model)

Abstract day divided into periods: morning, work, lunch, evening, night. Period transitions trigger intent ("time to go to work"). Departure is staggered randomly within a ~2-minute window per transition to produce organic traffic waves, not simultaneous stampedes.

During off-duty periods, ~30–50% of people visit a random leisure building. The rest stay home.

## Road Network Enhancements

Extends v0.1's road generation with lane structure, intersection control, and pedestrian paths.

### Lanes

- **Arterials** (main roads spanning the city): 2 lanes per direction
- **Side streets** (interior block roads): 1 lane per direction
- Lane data stored on road graph edges: lane count, direction, speed limit

### Intersections

Each intersection is classified during generation:

- **Traffic lights**: random probability, weighted heavily toward major intersections (arterial × arterial). ~30–40% of intersections get lights.
- **Yield/priority**: remaining intersections. Main road has right of way; side road yields.
- **Turn lanes**: present at signalised intersections on arterials

Traffic light cycles: simple green/red alternation per direction, fixed cycle time with slight per-intersection variation.

### Pedestrian paths

Generated paths within city blocks connect buildings to the nearest road edge. These are not full sidewalks along roads — they're short connector paths through block interiors, giving pedestrians shortcuts that cars can't use.

Rendered as faint emissive lines on the ground.

## Pathfinding & Mode Choice

### Route calculation

A* on the road network graph. Edge weights incorporate:

- Distance
- Speed limit (varies by road class)
- Current congestion estimate (imperfect — sampled periodically, not real-time)

Pedestrian paths are additional edges in the graph with walk-speed weights.

### Mode choice

When a person needs to travel, they estimate travel time for:

- **Walking**: pedestrian paths + road sidewalks at ~5 km/h
- **Driving**: road network at road-type speeds (~30–50 km/h), penalised by congestion estimate

They pick whichever they estimate to be faster. Short trips skew toward walking; long trips skew toward driving. Congestion awareness is approximate — people don't have perfect traffic information.

## Traffic Simulation

### Lane following

Cars are assigned to a lane when entering a road segment. They stay in lane unless overtaking. Lane changes happen on multi-lane stretches when the adjacent lane is moving faster and there's a gap.

### Collision avoidance

Cars maintain a following distance. When the car ahead is slower or stopped, they decelerate. At red lights and yield intersections, cars queue behind each other. Traffic jams form organically from real commuter demand — no artificial congestion.

### Overtaking

On multi-lane road segments (arterials), a car can move to an adjacent lane to pass a slower vehicle, provided there's sufficient gap. On single-lane segments, no overtaking — cars queue.

### Speed

Varies by road class. Arterials: ~50 km/h free-flow. Side streets: ~30 km/h. Actual speed reduced by congestion, traffic signals, and queuing.

### Car lifecycle

Trip-based spawn/despawn. When a person decides to drive:
1. Car entity spawns at the origin building's nearest road point
2. Car drives the computed route with the person "inside"
3. Car despawns at the destination building's nearest road point

Short fade-in/fade-out to soften the pop.

## ECS Architecture (Arch)

All simulation state lives in Arch ECS. Godot nodes are used only for rendering.

### Components (structs)

- `Position` — world position (Vector3)
- `Velocity` — current movement vector
- `Person` — residence, workplace, activity state, schedule data
- `Car` — lane assignment, route progress, current road segment
- `RouteProgress` — planned route (list of graph edges), progress along current edge
- `LaneOccupancy` — which lane slot this entity occupies (for collision queries)
- `RenderLink` — reference to the Godot visual node for this entity

### Systems

- **ScheduleSystem** — ticks day periods, triggers person intent transitions, staggers departures
- **PathfindingSystem** — computes routes for people who just received a new destination. Runs A* on road graph.
- **ModeChoiceSystem** — decides walk vs drive for each pending trip based on time estimates
- **CarSpawnSystem** — spawns/despawns car entities when people start/finish driving trips
- **TrafficSystem** — lane following, collision avoidance, overtaking, traffic light state
- **MovementSystem** — advances all moving entities along their routes each tick
- **RenderSyncSystem** — copies ECS positions to Godot node transforms each frame

### Threading

Arch's query model supports multi-threaded system execution. Simulation systems run on background threads; RenderSyncSystem runs on the main thread to update Godot nodes safely.

## Rendering

### People

Small coloured capsules (~0.5m tall). Colour indicates activity:
- Going to work: blue
- Going to leisure: green
- Going home: yellow
- At destination (stationary): dim/grey

### Cars

Neon-edged boxes (~2m long). Random accent colour from the v0.1 neon palette. Fade in on spawn, fade out on despawn.

### Pedestrian paths

Faint emissive lines on the ground within city blocks. Subtle — visible at medium zoom but not dominant.

### Traffic lights

Small emissive dots (red/green) at signalised intersections. Visible at medium zoom.

All new visuals match v0.1's neon-on-dark aesthetic.

## Debug / Observation UI

Since the player can't build anything in v0.2, the UI is for observation and debugging:

- **Click a person**: highlight their route on the road network, show home/work/destination and current activity in a small panel
- **Congestion overlay**: toggle-able heatmap on roads (green = free-flowing, red = jammed)
- **Time display**: current day-period shown on screen, plus speed controls (pause / 1× / 2× / 4×)
- **Population stats**: small counter showing total people, how many walking/driving/at-home/at-work

## Scene Architecture

Extends v0.1's scene tree:

```
Main (Node3D)
├── WorldEnvironment
├── CameraRig (Node3D)
│   └── Camera3D
├── CityGenerator (Node3D)
│   ├── Terrain (MeshInstance3D)
│   ├── Roads (Node3D)
│   ├── Buildings (Node3D)
│   └── PedestrianPaths (Node3D)
├── SimulationRoot (Node3D)          ← NEW
│   ├── PeopleVisuals (Node3D)       ← pool of capsule meshes
│   └── CarVisuals (Node3D)          ← pool of car meshes
└── UI (CanvasLayer)
    ├── GenerateButton (Button)
    ├── TimeControls (HBoxContainer)  ← NEW
    ├── PersonInfoPanel (PanelContainer) ← NEW
    └── StatsLabel (Label)            ← NEW
```

`SimulationManager.cs` (attached to SimulationRoot) owns the Arch `World`, creates all systems, and ticks them each frame. It also manages the visual node pools for people and cars.

## NuGet Dependencies

- `Arch` — ECS framework for simulation data and systems

## Scope Boundaries

Explicitly **not** in v0.2:
- Player-placed transit routes (v0.3)
- Buses, trams, or any public transport
- Economy or money
- Cargo/logistics simulation (factories tagged but not active)
- Day/night visual cycle (permanent night, time is abstract)
- Camera rotation
- Building construction or destruction
- Sound
