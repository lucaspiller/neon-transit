# Pedestrian Graph Design

This design adds an actual pedestrian network to the city sim. Right now walkers more or less move in a straight line, which is why they cut under roads, ignore the rendered paths, and generally look wrong. The fix is to stop treating pedestrian movement as a visual afterthought and give it a graph of its own. The main principle is simple: pedestrians walk on sidewalks adjacent to roads, and they only cross at intersections.

## Goals

The goal is to make pedestrians behave in a way that reads as intentional from the default camera. They should move on visible sidewalks, stay on the surface, and cross streets only where crossings exist. The rendered pedestrian network should also become the simulation network, so there is one source of truth instead of one thing for visuals and another for movement.

## Constraints

The routing rules are deliberately narrow. That keeps the implementation smaller and makes the behaviour easier to reason about.

- Sidewalks run adjacent to roads.
- If a road segment has multiple lanes, it gets sidewalks on both sides.
- Pedestrians can cross only at intersections.
- At an intersection, they may cross all connected road arms.
- Buildings connect into the sidewalk network rather than directly to road-centre nodes.

## Graph Model

The pedestrian network should be derived from the existing `RoadGraph`, not authored separately. That keeps the city generation pipeline intact and avoids inventing a second set of road geometry by hand.

Add a new `PedestrianGraph` in `Simulation/` with:

- `Node`: `Id`, `Position`, `Kind`
- `Edge`: `Id`, `FromNodeId`, `ToNodeId`, `Length`, `Kind`
- adjacency lookup, similar to `RoadGraph`

`Kind` should stay small and explicit:

- `Sidewalk`
- `Crossing`
- `BuildingAccess`

The important detail is node placement. For each road segment, generate sidewalk nodes offset from the road centreline by the carriageway half-width plus a sidewalk offset. For multi-lane segments, create sidewalk geometry on both sides. For single-lane segments, the initial implementation can keep a single sidewalk unless we decide later that every road should have two.

At intersections, create pedestrian nodes that represent the sidewalk corners or junction touch points. Those become the anchor points for both along-road sidewalk travel and legal crossings.

## How Sidewalks Are Built

Each directed road edge already knows its `Start`, `End`, `Direction`, `Perpendicular`, and lane count. That is enough to build sidewalk lanes next to it.

For a given road edge:

1. Compute carriageway width from lane count.
2. Offset one or two sidewalk lines from the road by `road half-width + sidewalk margin`.
3. Create pedestrian nodes at the start and end of each sidewalk line.
4. Connect those nodes with `Sidewalk` edges.

The graph builder should deduplicate intersection-side nodes so adjacent road segments meet at the same pedestrian junction instead of producing nearly-overlapping nodes that never connect. If that part is sloppy, pathfinding will quietly fail and everyone will look drunk.

## Intersections And Crossings

Crossings should exist only inside intersections. Pedestrians must not be able to jump from one side of a road to the other halfway down a block.

At each road intersection:

- gather all sidewalk-side nodes that touch that intersection
- connect them with `Crossing` edges according to the allowed crossing rule
- in this design, "allowed" means all connected road arms may be crossed

That means an intersection behaves like a little pedestrian transfer hub. A route can stay on the same side, turn onto a new street, or cross to another side, but only there.

## Building Access

Buildings should connect to the pedestrian graph through short access links. These are not freeform walking lines anymore, they are graph edges.

For each building:

1. Find the nearest compatible sidewalk node or sidewalk point on the adjacent block edge.
2. Create one building access node at the building entrance position.
3. Connect building access to the sidewalk graph with `BuildingAccess` edges.

This gives us a clean start and end point for every walking route. It also gives the car-arrival transition somewhere sensible to hand off to: the parked car can stop near a sidewalk node, then the person walks from there to the building access node.

## Routing

Walking routes should pathfind on `PedestrianGraph`. Driving routes stay on `RoadGraph`.

That changes trip construction in a couple of places:

- normal pedestrian trips pathfind from origin building access node to destination building access node
- car-arrival handoff pathfinds from the parked curb-side sidewalk node to the destination building access node

The route data should carry pedestrian waypoints or graph edge ids, not just a single destination point. Movement then advances waypoint by waypoint until the route completes.

I would keep pedestrian pathfinding simple for now. Plain shortest-path by edge length is enough. There's no obvious value in congestion-aware walking at this stage.

## Movement

Pedestrian movement should follow graph waypoints rather than walking directly at the destination. That fixes the pathing problem and most of the clipping problem in one go.

Each movement tick should:

1. read the current pedestrian route segment
2. move toward the next waypoint at walking speed
3. when close enough, advance to the next segment
4. clamp the resulting world position to the actual surface height

Surface height should come from the underlying terrain sample, with a small positive offset for rendering. If a pedestrian is on a sidewalk or crossing that sits above terrain visually, the movement code should use the same vertical convention as the rendered mesh. Visuals and movement need to agree here or we'll be back in the same hole.

## Rendering

The current `PedestrianPathGenerator` should stop rendering decorative building-to-node connectors. Replace it with renderer output derived from `PedestrianGraph`.

Render three things:

- sidewalk strips along road-adjacent pedestrian edges
- crossing strips at intersections
- building access connectors from entrance to sidewalk

Those strips should be built from the same node positions the movement system uses. If a strip is visible, it should be walkable. If a route is walkable, it should be visible. That removes a whole class of debugging nonsense later.

## Integration Points

This change touches generation, routing, movement, and visuals, but it does not need to rewrite the whole simulation.

Expected integration points:

- `Simulation/PedestrianGraph.cs`: new data model
- `Simulation/PedestrianGraphBuilder.cs`: derive graph from `RoadGraph` and `BuildingRegistry`
- `Simulation/Components.cs`: route data for pedestrian graph traversal
- `Simulation/Systems/ModeChoiceSystem.cs`: build walking routes from the pedestrian graph
- `Simulation/Systems/MovementSystem.cs`: follow pedestrian waypoints and clamp height
- `Simulation/PedestrianPathGenerator.cs` or a renamed renderer: render sidewalk/crossing/access meshes from the graph
- `CityGenerator.cs`: build and attach the pedestrian graph + rendered network
- `Simulation/SimulationManager.cs`: hold a reference to the pedestrian graph for systems that need it

## Debugging And Verification

This is the sort of feature that looks right until you actually watch 50 people try to use it. Keep the existing debug scaffolding and extend it for pedestrian routing.

Useful debug hooks:

- toggle to render pedestrian graph only
- toggle to render node markers at pedestrian intersections
- log node/edge counts for sidewalks, crossings, and building access
- optional route visualisation for a selected person using pedestrian waypoints

Verification should cover both compile-time and runtime checks:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-autoquit 3
```

Then do an actual visual pass. The build can tell us the code compiles, it can't tell us pedestrians are crossing a 4-lane road through the middle like ghosts.

## Non-Goals

This design does not try to model:

- traffic-light-aware pedestrian phases
- crowd avoidance between pedestrians
- curb ramps, lane-by-lane crossings, or median islands
- different sidewalk quality by district

Those can come later if the base graph proves solid.

## Recommendation

Build the pedestrian graph as a first-class simulation layer and make rendering read from it. That gives a clean boundary: roads are for cars, the pedestrian graph is for people, and crossings are explicit instead of implied. It is a bit more work than patching straight-line walkers, but it fixes the actual problem rather than making the bad movement less obvious.
