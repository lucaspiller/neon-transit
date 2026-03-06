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

This is the big change. The grid-based `RoadGenerator` gets replaced with a 4-phase district-seed generator.

**Phase 1: District seeds.** Poisson disk sampling scatters 8-15 district centres across the city (count scales with size). Each seed gets a district type (Downtown, Residential, Commercial, Industrial, Leisure) based on distance from city centre plus randomness. Seeds that land underwater or on steep terrain get rejected and resampled.

**Phase 2: Main arterial network.** District seeds are connected via Delaunay triangulation, then pruned to a spanning tree plus ~30% extra edges for loops. Each arterial follows a polyline between its two seeds, sampling 2-4 intermediate waypoints that prefer lower-slope terrain. This gives natural curves without spline math. Arterials avoid underwater areas. A ring road connects perimeter districts for good circulation.

**Phase 3: Local street branching.** Local streets branch off arterial waypoint nodes (and off existing local street nodes), not from district centres. After Phase 2, each arterial has intermediate waypoint nodes along it. Phase 3 walks those nodes and spawns local streets at varied angles (roughly perpendicular to the arterial ± random offset). Branched local streets can themselves spawn one level of sub-branches, creating a distributed tree of streets that grows outward from the arterials.

The district centre has no special role in local street generation. Instead, local street density is driven by whichever district is nearest to the arterial node being branched from. Downtown districts produce more branches per node; residential districts produce fewer. Where local roads from neighbouring districts get close (~15 units), they snap together to create cross-district shortcuts. All local roads terrain-follow and avoid water.

This matters because the previous design (branching from district centres) produced a spoke-and-star pattern that reads as a hub rather than a neighbourhood. Branching from arterials produces a more distributed layout that looks like a real city grew along its main roads.

**Phase 4: Road graph construction.** Every waypoint and intersection becomes a `RoadGraph.Node`. Every segment between adjacent nodes becomes a pair of directional `RoadGraph.Edge`s, same as the current model. Arterials get 2 lanes and higher speed limits. Local streets get 1 lane and lower speed limits. The data model is identical to today's; only the topology changes.

Road rendering uses the same lane/bed/stripe approach from the retheme, just between arbitrary node positions instead of axis-aligned grid lines. Each segment is projected onto terrain (height sampled at each node, road elevation offset added).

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

The main risk is connectivity. An organic network can produce disconnected subgraphs if the generation logic has bugs. The spanning tree in Phase 2 guarantees that all districts are reachable via arterials, and Phase 4 should validate that the final graph is connected before handing it to the simulation.

Second risk is performance at scale. A 400-unit city with dense branching produces more road segments, buildings, and trees than the current 120-unit grid. `MultiMeshInstance3D` for trees and the existing mesh-per-segment approach for roads should handle it, but it's worth profiling.

Third risk is the pedestrian graph. The current builder assumes grid-like road topology for crossing generation. It'll need care to handle T-junctions and odd angles gracefully.

Fourth risk is visual noise from pedestrian building-access edges. With scattered buildings, some end up far from any sidewalk, and the access line renders as a bright streak across the terrain. The ~20 unit cap on access edge length (see Adapted section above) prevents this, but it means some buildings become pedestrian-unreachable. That's acceptable for V1.

Verification stays the same pattern: build check plus visual check.

- `dotnet restore NeonTransit.sln`
- `dotnet build NeonTransit.sln`
- Run the debug scene, capture, and inspect.

Success means:
1. The road network reads as an organic city layout, not a grid.
2. Roads follow terrain elevation visibly.
3. Buildings cluster along roads with district-appropriate density.
4. Water fills low terrain areas, roads and buildings avoid it.
5. Trees fill open spaces between roads and buildings.
6. The simulation still runs (pathfinding works, cars drive, pedestrians walk).

## Scope Boundaries

This design doesn't add player road editing, bridges/tunnels, lane simulation, or formal zoning/parcels. It doesn't change the simulation logic, only the generation of the world the simulation operates on. Trees and water are visual; they don't affect gameplay beyond constraining where things spawn.
