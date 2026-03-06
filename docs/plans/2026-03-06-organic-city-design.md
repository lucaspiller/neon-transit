# Organic City Generator Design

**Goal:** Replace the grid-based city layout with an organic, district-driven road network on heightmap terrain. Make the city feel like a real place with hills, water, trees, and roads that follow the landscape instead of ignoring it. Support configurable city size so the generator scales from small test maps to proper big cities.

The current generator produces a 120-unit city on a 10x10 road grid. It works, but it reads as a board game. The terrain has elevation, but the roads sit on an axis-aligned grid that pretends the hills aren't there. Buildings fill rectangular blocks. The result is functional but boring.

The fix is structural: the road network needs to grow from the terrain and district layout rather than being stamped on top as a grid. Everything downstream (buildings, pedestrians, simulation) already operates on graph nodes and edges, so the data model doesn't need to change. The generation logic does.

Worth noting: this design anticipates player-placed roads eventually. The node-and-segment road model works for both procedural generation and a future editor.

## Terrain

The terrain generator keeps its Perlin noise heightmap but gets more configurability and a larger default footprint.

`CitySize` becomes the primary knob. Default bumps to ~400 units. The terrain footprint stays 35% larger than the city area. Subdivisions scale with city size (roughly 1 per 2.5 units) so mesh density stays consistent regardless of scale. Height scale becomes configurable too, with a default around 8 units for more dramatic hills at the bigger map size.

A configurable `WaterLevel` height defines the water line. Terrain below this level is underwater. A single flat `MeshInstance3D` plane sits at that height, covering the full terrain footprint. The material is semi-transparent dark blue/teal with emission for glow, matching the existing palette. A simple UV-scroll shader gives it subtle motion without any fluid simulation.

The mesh generation itself doesn't change structurally. Still a subdivided plane with noise-sampled heights and the triangle overlay from the retheme.

## Road Network Generation

This is the big change. The grid-based `RoadGenerator` gets replaced with a multi-phase district-seed generator.

**Phase 1: District seeds.** Poisson disk sampling scatters 8-15 district centres across the city (count scales with size). Each seed gets a district type (Downtown, Residential, Commercial, Industrial, Leisure) based on distance from city centre plus randomness. Seeds that land underwater or on steep terrain get rejected and resampled.

**Phase 2: Arterial topology.** District seeds are connected through a constrained neighbour graph, not an all-pairs graph. In practice that means each district only considers a small set of nearby dry neighbours (roughly its 3 closest), then the generator runs a spanning tree plus a couple of extra loop edges on that candidate graph. Outer districts, chosen by distance from the city centre and sorted by polar angle, can get optional perimeter links to form a loose ring road where the hops are sensible. This is the main fix for the long diagonal cuts that currently slice across the city.

The important constraint is that extra arterial loops can only come from that nearby-candidate graph. They can't appear as arbitrary district-to-district shortcuts just because the distance sort happened to like them.

**Phase 3: Arterial geometry.** Each chosen arterial edge becomes a terrain-following polyline between its two districts, with 2-4 intermediate waypoints that bias toward lower slope. If a waypoint lands very close to an existing road node, it snaps to that node. Otherwise the provisional geometry is kept and handed to the next phase for junction resolution. Arterials still avoid underwater areas.

**Phase 4: Junction resolution.** Once the provisional arterial and local-road geometry exists, the generator planarises it. Any XZ crossing between segments gets split into a real junction node, near-miss endpoints get merged onto nearby segments, and tiny accidental stubs get pruned. After this phase, every visible road meeting is a graph node. There shouldn't be any rendered X-crossings that don't exist in the simulation graph.

**Phase 5: Local street branching.** Local streets branch off arterial geometry, not from district centres. Each branch direction is derived from the parent road tangent, usually left or right of the parent road with some jitter, so neighbourhood streets leave a corridor in a believable way. One level of sub-branches can grow from local leaves, again using the incoming segment direction as the reference.

The district centre has no special role in local street generation. Local density is driven by the nearest district to the branch anchor. Downtown anchors produce more branches, residential anchors fewer. Candidate local segments are rejected if they duplicate an existing corridor, create a very awkward acute junction, run into water, or leave the map bounds. Nearby leaves can still snap together for cross-district shortcuts, but only after the network has been planarised.

**Phase 6: Road graph construction.** Every waypoint and resolved junction becomes a `RoadGraph.Node`. Every segment between adjacent nodes becomes a pair of directional `RoadGraph.Edge`s, same as the current model. Arterials get 2 lanes and higher speed limits. Local streets get 1 lane and lower speed limits. The data model is identical to today's; only the topology changes.

**Phase 7: Curve smoothing.** After topology is finalised, a Chaikin corner-cutting pass runs only over degree-2 polyline chains. Junction nodes stay fixed. One pass is enough to round off harsh bends so roads read as gentle curves instead of jagged line segments. The terrain height at each new smoothed node is re-sampled so roads still follow elevation.

Road rendering still uses the same lane/bed/stripe approach from the retheme, just between arbitrary node positions instead of axis-aligned grid lines. Each segment is projected onto terrain (height sampled at each node, road elevation offset added). Rendering should respect hierarchy, though: arterials keep the bright lane markings, local streets render as darker ribbons with much quieter markings, or none at all. Otherwise the network still reads as a pile of glowing wires even when the topology is better.

## Building Placement

Buildings switch from grid-block lot subdivision to proximity scatter along roads.

For each road segment, building positions scatter along both sides at a setback distance (~3-5 units from road centre). Spacing between buildings varies by district type: tighter in downtown, looser in residential. Buildings only go on dry land above the water threshold, and only on terrain below a max slope.

Building size and type are driven by district type instead of the current distance-from-centre formula. Downtown districts produce tall commercial buildings. Residential districts produce shorter, more spread out structures. Mixed districts get variety.

Density is configurable per district type. Downtown fills ~80% of available positions, residential ~50%. A simple minimum-distance check between buildings handles collision avoidance. No formal lot subdivision for V1.

The `BuildingRegistry` data model doesn't change. Buildings still have an ID, position, type, and capacity.

## Trees

Trees are purely decorative, matching the terrain palette (dark teal/cyan family).

Placement uses Poisson disk sampling on terrain, filtered to avoid roads (minimum distance from any road segment), buildings, water, and steep slopes. Higher density in residential districts, lower in downtown, none underwater.

Visually they're simple low-poly cone meshes with slight height and scale variation. Rendered via `MultiMeshInstance3D` for instanced drawing, so thousands of trees don't mean thousands of scene nodes.

## Impact on Existing Systems

The simulation layer needs minimal changes because `RoadGraph` and `PedestrianGraph` data models stay the same. Only how they're populated changes.

**Unchanged:**
- `Pathfinder.cs`: still A* on the same graph structure. Edge lengths are already computed from node positions.
- `MovementSystem`, `CarSpawnSystem`, `TrafficSystem`, `RenderSyncSystem`: they operate on graph nodes/edges and `SimPosition`, which are position-based, not grid-based.
- `SimulationManager`, `ScheduleSystem`, `ModeChoiceSystem`: they work with building IDs and graph node IDs.
- `Components.cs`: entity data model unchanged.

**Adapted:**
- `RoadGraphBuilder.cs`: rewritten to consume the new road network output (list of nodes and segments) instead of iterating over grid lines. Same `RoadGraph` output.
- `PedestrianGraphBuilder.cs`: same sidewalk/crossing logic, just runs on non-grid road edges. Building-access edges get capped at ~20 units; if a building's nearest sidewalk node is further than that, the connection is skipped. The building still exists visually and in the `BuildingRegistry` but won't participate in pedestrian pathfinding. Without this cap, scattered buildings far from roads produce long bright access lines that clutter the scene.
- `CityGenerator.cs`: orchestration changes to call the new road generator and pass output to graph builders.
- `CameraRig.cs`: default camera distance adjusted for the larger city.

## Risks and Verification

The main risk is connectivity. An organic network can produce disconnected subgraphs if the generation logic has bugs, especially once junction resolution starts splitting and merging segments. The constrained spanning tree in Phase 2 should still guarantee district-to-district reachability, and Phase 6 should validate that the final graph is connected before handing it to the simulation.

Second risk is performance at scale. A 400-unit city with dense branching produces more road segments, buildings, and trees than the current 120-unit grid. Trees are already instanced, and road rendering is already batched, but it's still worth profiling wide zoom levels because the road graph and pedestrian graph both get denser.

Third risk is junction quality. Planarising by brute force can produce a lot of tiny segments or ugly near-duplicate nodes if the tolerances are off. That's fixable, but it needs tests plus a visual pass.

Fourth risk is the pedestrian graph. The current builder assumes grid-like road topology for crossing generation. It'll need care to handle T-junctions and odd angles gracefully.

Fifth risk is visual noise from pedestrian building-access edges. With scattered buildings, some end up far from any sidewalk, and the access line renders as a bright streak across the terrain. The ~20 unit cap on access edge length (see Adapted section above) prevents this, but it means some buildings become pedestrian-unreachable. That's acceptable for V1.

Verification stays the same pattern: build check plus visual check.

- `dotnet restore NeonTransit.sln`
- `dotnet build NeonTransit.sln`
- Run the debug scene, capture, and inspect.

Success means:
1. The road network reads as an organic city layout, not a grid.
2. There are no long arbitrary diagonal arterials cutting across unrelated districts.
3. There are no visible X-crossings without a resolved junction node.
4. Local streets leave arterial corridors in believable left/right patterns instead of radial starbursts.
5. Roads follow terrain elevation visibly.
6. Buildings cluster along roads with district-appropriate density.
7. Water fills low terrain areas, roads and buildings avoid it.
8. Trees fill open spaces between roads and buildings.
9. The simulation still runs (pathfinding works, cars drive, pedestrians walk).

## Scope Boundaries

This design doesn't add player road editing, bridges/tunnels, lane simulation, or formal zoning/parcels. It doesn't change the simulation logic, only the generation of the world the simulation operates on. Trees and water are visual; they don't affect gameplay beyond constraining where things spawn.
