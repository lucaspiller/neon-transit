# Pedestrian Graph Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace decorative pedestrian connectors with a real sidewalk-and-crossing graph that walkers use for routing and movement.

**Architecture:** Build a `PedestrianGraph` from `RoadGraph` and `BuildingRegistry`, then route all walking trips across that graph instead of moving in straight lines. The same graph also drives the rendered sidewalks, crossings, and building access strips, so pedestrian visuals and simulation use the same data.

**Tech Stack:** Godot 4.6, C#, .NET 8, Arch ECS.

---

### Task 1: Add pedestrian graph primitives

**Files:**
- Create: `Simulation/PedestrianGraph.cs`
- Modify: `Simulation/BuildingData.cs`

Add a graph model for sidewalks, crossings, and building-access links. Extend building metadata with the pedestrian access node id generated for that building.

### Task 2: Build the pedestrian graph from roads and buildings

**Files:**
- Create: `Simulation/PedestrianGraphBuilder.cs`
- Modify: `CityGenerator.cs`

Derive sidewalk nodes and edges from the road graph, add legal crossing links only at intersections, attach buildings through access edges, and store the resulting graph on `CityGenerator`.

### Task 3: Replace decorative pedestrian rendering

**Files:**
- Modify: `Simulation/PedestrianPathGenerator.cs`
- Modify: `CityGenerator.cs`

Render sidewalks, crossings, and building-access strips from the pedestrian graph, replacing the old building-to-road connectors.

### Task 4: Route walking trips on the pedestrian graph

**Files:**
- Modify: `Simulation/Pathfinder.cs`
- Modify: `Simulation/Components.cs`
- Modify: `Simulation/SimulationManager.cs`
- Modify: `Main.cs`
- Modify: `Simulation/Systems/ModeChoiceSystem.cs`

Add pedestrian pathfinding, extend route data with walking waypoints, pass the pedestrian graph into the simulation manager, and generate walking routes from building access node to building access node.

### Task 5: Move walkers along graph waypoints

**Files:**
- Modify: `Simulation/Systems/MovementSystem.cs`
- Modify: `Simulation/Systems/TrafficSystem.cs`

Advance walkers waypoint-by-waypoint on the pedestrian graph, keep them on the visible sidewalk/crossing geometry, and make car-arrival handoff build a valid sidewalk approach instead of a straight-line walk.

### Task 6: Verify

**Files:**
- None

Run:
- `dotnet build NeonTransit.sln`
- `/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-autoquit 3`
