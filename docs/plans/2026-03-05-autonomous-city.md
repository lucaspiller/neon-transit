# Autonomous City Life v0.2 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add living city simulation — people, cars, traffic, lane discipline, and debug UI — on top of v0.1's generated cyberpunk cityscape.

**Architecture:** Arch ECS owns all simulation state. Godot nodes are rendering-only. A `SimulationManager` (Godot Node3D) owns the Arch `World`, ticks systems each frame, and manages visual node pools. Existing generators are extended to produce lane data, building types, and pedestrian paths. A road graph with A* pathfinding drives all routing.

**Tech Stack:** Godot 4.6, C# with Godot.NET.Sdk 4.6.1, .NET 8.0, Arch ECS (NuGet).

**Design doc:** `docs/plans/2026-03-05-autonomous-city-design.md`

---

### Task 1: Add Arch ECS NuGet dependency

**Files:**
- Modify: `NeonTransit.csproj`

**Step 1: Add Arch package reference**

Add a `<PackageReference>` for Arch inside a new `<ItemGroup>` in the csproj:

```xml
<Project Sdk="Godot.NET.Sdk/4.6.1">

  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <AssemblyName>NeonTransit</AssemblyName>
    <RootNamespace>NeonTransit</RootNamespace>
    <EnableDynamicLoading>true</EnableDynamicLoading>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>

  <ItemGroup>
    <PackageReference Include="Arch" Version="1.*" />
  </ItemGroup>

</Project>
```

**Step 2: Restore and build**

Run: `dotnet restore NeonTransit.sln`
Expected: restores Arch package.

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add NeonTransit.csproj
git commit -m "Add Arch ECS NuGet dependency"
```

---

### Task 2: Road graph data model

Build a `RoadGraph` that represents the road network as nodes and directed edges with lane info. This is the foundation all pathfinding and traffic simulation builds on.

**Files:**
- Create: `Simulation/RoadGraph.cs`

**Step 1: Write RoadGraph**

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

/// <summary>
/// Represents a road network as a directed graph.
/// Nodes are intersection points. Edges are road segments with lane data.
/// </summary>
public class RoadGraph
{
    public struct Node
    {
        public int Id;
        public Vector3 Position;
        /// <summary>True if this intersection has traffic lights.</summary>
        public bool HasTrafficLight;
        /// <summary>True if this is an arterial intersection (row/col 0 or last).</summary>
        public bool IsArterial;
    }

    public struct Edge
    {
        public int Id;
        public int FromNodeId;
        public int ToNodeId;
        /// <summary>Lanes in the direction From→To.</summary>
        public int LanesForward;
        /// <summary>World-space length of this segment.</summary>
        public float Length;
        /// <summary>Speed limit in world units per second.</summary>
        public float SpeedLimit;
        /// <summary>Start position in world space.</summary>
        public Vector3 Start;
        /// <summary>End position in world space.</summary>
        public Vector3 End;
        /// <summary>Normalised direction vector (From→To) on XZ.</summary>
        public Vector3 Direction;
        /// <summary>Perpendicular vector (left of direction on XZ).</summary>
        public Vector3 Perpendicular;
    }

    public List<Node> Nodes { get; } = new();
    public List<Edge> Edges { get; } = new();

    // Lookup: nodeId → list of outgoing edge ids
    private readonly Dictionary<int, List<int>> _adjacency = new();

    public void AddNode(Node node)
    {
        Nodes.Add(node);
        _adjacency[node.Id] = new List<int>();
    }

    public void AddEdge(Edge edge)
    {
        Edges.Add(edge);
        if (_adjacency.TryGetValue(edge.FromNodeId, out var list))
            list.Add(edge.Id);
    }

    public List<int> GetOutgoingEdges(int nodeId)
    {
        return _adjacency.TryGetValue(nodeId, out var list) ? list : new List<int>();
    }

    /// <summary>Find the graph node nearest to a world position.</summary>
    public int NearestNode(Vector3 worldPos)
    {
        int best = 0;
        float bestDist = float.MaxValue;
        for (int i = 0; i < Nodes.Count; i++)
        {
            float d = Nodes[i].Position.DistanceSquaredTo(worldPos);
            if (d < bestDist)
            {
                bestDist = d;
                best = Nodes[i].Id;
            }
        }
        return best;
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/RoadGraph.cs
git commit -m "Add RoadGraph data model with nodes, edges, and adjacency"
```

---

### Task 3: Build RoadGraph from RoadGenerator output

Extract a graph from v0.1's `RoadNetwork` struct. Each grid intersection becomes a node; each active segment becomes two directed edges (one per direction). Arterials get more lanes.

**Files:**
- Create: `Simulation/RoadGraphBuilder.cs`

**Step 1: Write RoadGraphBuilder**

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class RoadGraphBuilder
{
    /// <summary>
    /// Build a RoadGraph from the v0.1 road network.
    /// </summary>
    public static RoadGraph Build(
        RoadGenerator.RoadNetwork network,
        FastNoiseLite noise,
        float heightScale,
        uint seed)
    {
        var graph = new RoadGraph();
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xGRPH;

        float[] xLines = network.XLines;
        float[] zLines = network.ZLines;

        // Create a node at every grid intersection.
        // nodeId = row * xLines.Length + col
        var nodeIds = new int[zLines.Length, xLines.Length];
        int nextNodeId = 0;

        for (int row = 0; row < zLines.Length; row++)
        {
            for (int col = 0; col < xLines.Length; col++)
            {
                float x = xLines[col];
                float z = zLines[row];
                float y = TerrainGenerator.SampleHeight(noise, heightScale, x, z);

                bool isBoundary = row == 0 || row == zLines.Length - 1
                               || col == 0 || col == xLines.Length - 1;

                // Traffic light probability: higher for arterial (boundary) intersections.
                float lightChance = isBoundary ? 0.6f : 0.15f;
                bool hasLight = rng.Randf() < lightChance;

                int id = nextNodeId++;
                nodeIds[row, col] = id;
                graph.AddNode(new RoadGraph.Node
                {
                    Id = id,
                    Position = new Vector3(x, y, z),
                    HasTrafficLight = hasLight,
                    IsArterial = isBoundary,
                });
            }
        }

        // Arterial speed ~14 units/s (~50 km/h at scale), side street ~8 units/s (~30 km/h).
        const float arterialSpeed = 14.0f;
        const float sideStreetSpeed = 8.0f;

        int nextEdgeId = 0;

        // Horizontal segments → edges
        foreach (var (row, col) in network.HorizontalSegments)
        {
            int fromNode = nodeIds[row, col];
            int toNode = nodeIds[row, col + 1];
            bool isArterial = row == 0 || row == zLines.Length - 1;
            int lanes = isArterial ? 2 : 1;
            float speed = isArterial ? arterialSpeed : sideStreetSpeed;

            var fromPos = graph.Nodes[fromNode].Position;
            var toPos = graph.Nodes[toNode].Position;
            float length = fromPos.DistanceTo(toPos);
            var dir = (toPos - fromPos).Normalized();
            var perp = new Vector3(-dir.Z, 0, dir.X);

            // Forward edge (col → col+1)
            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = fromNode,
                ToNodeId = toNode,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = fromPos,
                End = toPos,
                Direction = dir,
                Perpendicular = perp,
            });

            // Reverse edge (col+1 → col)
            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = toNode,
                ToNodeId = fromNode,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = toPos,
                End = fromPos,
                Direction = -dir,
                Perpendicular = -perp,
            });
        }

        // Vertical segments → edges
        foreach (var (col, row) in network.VerticalSegments)
        {
            int fromNode = nodeIds[row, col];
            int toNode = nodeIds[row + 1, col];
            bool isArterial = col == 0 || col == xLines.Length - 1;
            int lanes = isArterial ? 2 : 1;
            float speed = isArterial ? arterialSpeed : sideStreetSpeed;

            var fromPos = graph.Nodes[fromNode].Position;
            var toPos = graph.Nodes[toNode].Position;
            float length = fromPos.DistanceTo(toPos);
            var dir = (toPos - fromPos).Normalized();
            var perp = new Vector3(-dir.Z, 0, dir.X);

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = fromNode,
                ToNodeId = toNode,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = fromPos,
                End = toPos,
                Direction = dir,
                Perpendicular = perp,
            });

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = toNode,
                ToNodeId = fromNode,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = toPos,
                End = fromPos,
                Direction = -dir,
                Perpendicular = -perp,
            });
        }

        return graph;
    }
}
```

Note: `0xGRPH` is not valid hex. Use `0x47525048` or a simpler constant like `0xAA55` for the seed XOR. The implementing agent should pick a valid hex literal.

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/RoadGraphBuilder.cs
git commit -m "Add RoadGraphBuilder to extract graph from road network"
```

---

### Task 4: A* pathfinder on road graph

**Files:**
- Create: `Simulation/Pathfinder.cs`

**Step 1: Write Pathfinder**

Implements A* on `RoadGraph`. Returns a list of edge ids forming the shortest-time path.

```csharp
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class Pathfinder
{
    /// <summary>
    /// Find the fastest path between two graph nodes.
    /// Returns list of edge IDs, or empty list if no path.
    /// </summary>
    /// <param name="graph">The road graph.</param>
    /// <param name="fromNodeId">Start node.</param>
    /// <param name="toNodeId">End node.</param>
    /// <param name="congestion">Optional: edge id → congestion multiplier (1.0 = free, >1 = slower). Null = ignore congestion.</param>
    public static List<int> FindPath(
        RoadGraph graph,
        int fromNodeId,
        int toNodeId,
        float[]? congestion = null)
    {
        if (fromNodeId == toNodeId) return new List<int>();

        // A* with time-based cost (distance / speed * congestion).
        var gScore = new Dictionary<int, float> { [fromNodeId] = 0 };
        var fScore = new Dictionary<int, float>();
        var cameFromEdge = new Dictionary<int, int>(); // nodeId → edge that got us here
        var cameFromNode = new Dictionary<int, int>(); // nodeId → previous nodeId

        // Heuristic: straight-line distance / max speed
        var goalPos = graph.Nodes[toNodeId].Position;
        const float maxSpeed = 14.0f;

        float Heuristic(int nodeId)
        {
            return graph.Nodes[nodeId].Position.DistanceTo(goalPos) / maxSpeed;
        }

        fScore[fromNodeId] = Heuristic(fromNodeId);

        // Priority queue: (fScore, nodeId)
        var open = new SortedSet<(float f, int node)>(
            Comparer<(float f, int node)>.Create((a, b) =>
            {
                int c = a.f.CompareTo(b.f);
                return c != 0 ? c : a.node.CompareTo(b.node);
            }));
        open.Add((fScore[fromNodeId], fromNodeId));

        var closed = new HashSet<int>();

        while (open.Count > 0)
        {
            var (_, current) = open.Min;
            open.Remove(open.Min);

            if (current == toNodeId)
            {
                // Reconstruct path.
                var path = new List<int>();
                int node = toNodeId;
                while (cameFromEdge.ContainsKey(node))
                {
                    path.Add(cameFromEdge[node]);
                    node = cameFromNode[node];
                }
                path.Reverse();
                return path;
            }

            if (!closed.Add(current)) continue;

            foreach (int edgeId in graph.GetOutgoingEdges(current))
            {
                var edge = graph.Edges[edgeId];
                int neighbour = edge.ToNodeId;
                if (closed.Contains(neighbour)) continue;

                float congestionMul = congestion != null && edgeId < congestion.Length
                    ? congestion[edgeId]
                    : 1.0f;
                float edgeTime = edge.Length / (edge.SpeedLimit / congestionMul);

                float tentG = gScore[current] + edgeTime;
                if (!gScore.ContainsKey(neighbour) || tentG < gScore[neighbour])
                {
                    gScore[neighbour] = tentG;
                    fScore[neighbour] = tentG + Heuristic(neighbour);
                    cameFromEdge[neighbour] = edgeId;
                    cameFromNode[neighbour] = current;
                    open.Add((fScore[neighbour], neighbour));
                }
            }
        }

        return new List<int>(); // No path found.
    }

    /// <summary>
    /// Estimate travel time for a path (list of edge ids).
    /// </summary>
    public static float EstimateTime(RoadGraph graph, List<int> path, float[]? congestion = null)
    {
        float total = 0;
        foreach (int edgeId in path)
        {
            var edge = graph.Edges[edgeId];
            float congestionMul = congestion != null && edgeId < congestion.Length
                ? congestion[edgeId]
                : 1.0f;
            total += edge.Length / (edge.SpeedLimit / congestionMul);
        }
        return total;
    }

    /// <summary>
    /// Estimate walk time as straight-line distance at walk speed.
    /// </summary>
    public static float EstimateWalkTime(RoadGraph graph, int fromNode, int toNode)
    {
        const float walkSpeed = 1.4f; // ~5 km/h in world units/s
        float dist = graph.Nodes[fromNode].Position.DistanceTo(graph.Nodes[toNode].Position);
        return dist / walkSpeed;
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Pathfinder.cs
git commit -m "Add A* pathfinder on road graph with congestion support"
```

---

### Task 5: Building types and metadata

Extend `BuildingGenerator` to tag each building with a type and store metadata for the simulation. The generator already iterates over lots — we add type assignment and a data output.

**Files:**
- Create: `Simulation/BuildingData.cs`
- Modify: `BuildingGenerator.cs`

**Step 1: Create BuildingData**

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum BuildingType
{
    Residential,
    Commercial,  // offices, factories
    Leisure,
}

public struct BuildingInfo
{
    public int Id;
    public BuildingType Type;
    public Vector3 Position;     // world-space centre at ground level
    /// <summary>Nearest road graph node id.</summary>
    public int NearestNodeId;
    /// <summary>Capacity: how many people can live/work/visit here.</summary>
    public int Capacity;
}

public class BuildingRegistry
{
    public List<BuildingInfo> All { get; } = new();
    public List<int> Residential { get; } = new();
    public List<int> Commercial { get; } = new();
    public List<int> Leisure { get; } = new();

    public void Add(BuildingInfo info)
    {
        All.Add(info);
        switch (info.Type)
        {
            case BuildingType.Residential: Residential.Add(info.Id); break;
            case BuildingType.Commercial: Commercial.Add(info.Id); break;
            case BuildingType.Leisure: Leisure.Add(info.Id); break;
        }
    }
}
```

**Step 2: Modify BuildingGenerator to produce BuildingRegistry**

Change the `Generate` method signature to also return a `BuildingRegistry`. Add a `BuildingRegistry` parameter that the method populates. Each lot gets typed based on distance from centre + noise:

- Distance > 60% of max → mostly Residential (80% R, 10% C, 10% L)
- Distance < 30% of max → mostly Commercial (60% C, 20% R, 20% L)
- Middle ring → mixed (40% R, 30% C, 30% L)

The implementing agent should:
1. Add `using NeonTransit.Simulation;` at the top of `BuildingGenerator.cs`
2. Change `Generate` to accept an additional `BuildingRegistry registry` parameter and a `RoadGraph graph` parameter
3. Inside the lot loop, after computing `dist` and `distFactor`, assign a `BuildingType` using the probability bands above and `rng.Randf()`
4. After placing each building, call `registry.Add(...)` with the info including `graph.NearestNode(position)` for the nearest node
5. Capacity: residential = 2-8 people, commercial = 5-20, leisure = 10-50

**Step 3: Update CityGenerator to pass the new params**

In `CityGenerator.Generate`, after building the road graph (Task 3), pass it and a new `BuildingRegistry` to `BuildingGenerator.Generate`. Store both on the `CityGenerator` as public properties so `SimulationManager` can access them.

**Step 4: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 5: Commit**

```bash
git add Simulation/BuildingData.cs BuildingGenerator.cs CityGenerator.cs
git commit -m "Add building types, registry, and road graph integration"
```

---

### Task 6: Pedestrian path generation

Generate short connector paths within city blocks linking buildings to the nearest road edge.

**Files:**
- Create: `Simulation/PedestrianPathGenerator.cs`

**Step 1: Write PedestrianPathGenerator**

For each building, create a connector path (straight line) from the building position to the nearest point on the block's surrounding road segments. Add these as pedestrian-only edges to the road graph (with walk speed).

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianPathGenerator
{
    public struct PedestrianPath
    {
        public Vector3 Start; // building position
        public Vector3 End;   // road edge point
    }

    /// <summary>
    /// Generate pedestrian connector paths and add walk-speed edges to the road graph.
    /// Returns the path segments for rendering.
    /// </summary>
    public static List<PedestrianPath> Generate(
        BuildingRegistry buildings,
        RoadGraph graph)
    {
        var paths = new List<PedestrianPath>();
        const float walkSpeed = 1.4f; // ~5 km/h

        foreach (var building in buildings.All)
        {
            int nearestNode = building.NearestNodeId;
            var nodePos = graph.Nodes[nearestNode].Position;
            float dist = building.Position.DistanceTo(nodePos);

            if (dist < 0.5f) continue; // already on the road

            paths.Add(new PedestrianPath
            {
                Start = building.Position,
                End = nodePos,
            });

            // We don't add walking edges to the main road graph — walking uses
            // straight-line estimation. The paths are for rendering only.
        }

        return paths;
    }

    /// <summary>
    /// Render pedestrian paths as faint emissive lines on the ground.
    /// </summary>
    public static Node3D Render(List<PedestrianPath> paths)
    {
        var root = new Node3D { Name = "PedestrianPaths" };
        var mat = new StandardMaterial3D
        {
            AlbedoColor = new Color(0.0f, 0.5f, 0.8f, 0.3f),
            EmissionEnabled = true,
            Emission = new Color(0.0f, 0.4f, 0.7f),
            EmissionEnergyMultiplier = 0.8f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };

        foreach (var path in paths)
        {
            var st = new SurfaceTool();
            st.Begin(Mesh.PrimitiveType.Triangles);

            // Thin quad along the path
            var dir = (path.End - path.Start).Normalized();
            var perp = new Vector3(-dir.Z, 0, dir.X);
            float halfWidth = 0.15f;
            float elevation = 0.12f;

            var a = path.Start + perp * halfWidth + Vector3.Up * elevation;
            var b = path.Start - perp * halfWidth + Vector3.Up * elevation;
            var c = path.End - perp * halfWidth + Vector3.Up * elevation;
            var d = path.End + perp * halfWidth + Vector3.Up * elevation;

            st.SetNormal(Vector3.Up);
            st.AddVertex(a);
            st.SetNormal(Vector3.Up);
            st.AddVertex(b);
            st.SetNormal(Vector3.Up);
            st.AddVertex(c);

            st.SetNormal(Vector3.Up);
            st.AddVertex(a);
            st.SetNormal(Vector3.Up);
            st.AddVertex(c);
            st.SetNormal(Vector3.Up);
            st.AddVertex(d);

            st.SetMaterial(mat);
            root.AddChild(new MeshInstance3D { Mesh = st.Commit() });
        }

        return root;
    }
}
```

**Step 2: Wire into CityGenerator**

After building the road graph and building registry, call `PedestrianPathGenerator.Generate` and `Render`, add the render node as a child.

**Step 3: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 4: Commit**

```bash
git add Simulation/PedestrianPathGenerator.cs CityGenerator.cs
git commit -m "Add pedestrian path generation and rendering"
```

---

### Task 7: ECS components

Define all Arch ECS component structs used by the simulation.

**Files:**
- Create: `Simulation/Components.cs`

**Step 1: Write Components**

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum ActivityState
{
    AtHome,
    CommutingToWork,
    AtWork,
    CommutingToLeisure,
    AtLeisure,
    CommutingHome,
}

public enum TravelMode
{
    Walking,
    Driving,
}

// -- Person components --

public struct Person
{
    public int ResidenceBuildingId;
    public int WorkplaceBuildingId;
    public ActivityState Activity;
    /// <summary>Sim-time when the current activity started.</summary>
    public float ActivityStartTime;
}

public struct TravelIntent
{
    public int DestinationBuildingId;
    public int OriginNodeId;
    public int DestinationNodeId;
}

public struct Route
{
    public List<int> EdgeIds;  // road graph edge path
    public int CurrentEdgeIndex;
    public float ProgressAlongEdge; // 0..1 within current edge
    public TravelMode Mode;
}

// -- Car components --

public struct Car
{
    public int LaneIndex;       // which lane (0-based from road edge)
    public int CurrentEdgeId;
    public float Speed;         // current speed in world units/s
}

// -- Shared components --

public struct SimPosition
{
    public Vector3 Value;
}

public struct SimVelocity
{
    public Vector3 Value;
}

/// <summary>Link to a Godot visual node for rendering.</summary>
public struct RenderLink
{
    public int PoolIndex;  // index into the visual node pool
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Components.cs
git commit -m "Add Arch ECS component structs for simulation"
```

---

### Task 8: SimulationManager and ECS world bootstrap

The core orchestrator: creates the Arch World, spawns person entities, instantiates systems, and ticks them.

**Files:**
- Create: `Simulation/SimulationManager.cs`

**Step 1: Write SimulationManager**

```csharp
using Arch.Core;
using Godot;

namespace NeonTransit.Simulation;

public partial class SimulationManager : Node3D
{
    public World EcsWorld { get; private set; } = null!;
    public RoadGraph Graph { get; set; } = null!;
    public BuildingRegistry Buildings { get; set; } = null!;
    public float SimTime { get; private set; }
    public float TimeScale { get; set; } = 1.0f;
    public bool Paused { get; set; }

    // Day period durations in sim-seconds.
    // Total day = 600s (10 min real-time at 1x).
    public const float DayLength = 600f;
    public const float MorningStart = 0f;
    public const float WorkStart = 60f;    // commute → work
    public const float LunchStart = 270f;  // midday break
    public const float EveningStart = 420f; // leave work
    public const float NightStart = 540f;   // go home

    // Systems (initialized in Init)
    private ScheduleSystem _scheduleSystem = null!;
    private ModeChoiceSystem _modeChoiceSystem = null!;
    private PathfindingSystem _pathfindingSystem = null!;
    private CarSpawnSystem _carSpawnSystem = null!;
    private TrafficSystem _trafficSystem = null!;
    private MovementSystem _movementSystem = null!;
    private RenderSyncSystem _renderSyncSystem = null!;

    // Visual pools
    public Node3D PeopleVisuals { get; private set; } = null!;
    public Node3D CarVisuals { get; private set; } = null!;

    /// <summary>Congestion data: edge id → multiplier (1.0 = free).</summary>
    public float[] Congestion = null!;

    public void Init(RoadGraph graph, BuildingRegistry buildings, uint seed)
    {
        Graph = graph;
        Buildings = buildings;
        Congestion = new float[graph.Edges.Count];
        for (int i = 0; i < Congestion.Length; i++) Congestion[i] = 1.0f;

        EcsWorld = World.Create();

        PeopleVisuals = new Node3D { Name = "PeopleVisuals" };
        AddChild(PeopleVisuals);
        CarVisuals = new Node3D { Name = "CarVisuals" };
        AddChild(CarVisuals);

        // Spawn people
        PopulationSpawner.Spawn(EcsWorld, buildings, seed);

        // Initialize systems
        _scheduleSystem = new ScheduleSystem(this);
        _modeChoiceSystem = new ModeChoiceSystem(this);
        _pathfindingSystem = new PathfindingSystem(this);
        _carSpawnSystem = new CarSpawnSystem(this);
        _trafficSystem = new TrafficSystem(this);
        _movementSystem = new MovementSystem(this);
        _renderSyncSystem = new RenderSyncSystem(this);
    }

    public override void _Process(double delta)
    {
        if (Paused) return;

        float dt = (float)delta * TimeScale;
        SimTime += dt;

        // Wrap day
        if (SimTime >= DayLength)
            SimTime -= DayLength;

        _scheduleSystem.Tick(dt);
        _modeChoiceSystem.Tick(dt);
        _pathfindingSystem.Tick(dt);
        _carSpawnSystem.Tick(dt);
        _trafficSystem.Tick(dt);
        _movementSystem.Tick(dt);
        _renderSyncSystem.Tick(dt);
    }

    /// <summary>Get the current day period.</summary>
    public DayPeriod CurrentPeriod()
    {
        if (SimTime < WorkStart) return DayPeriod.Morning;
        if (SimTime < LunchStart) return DayPeriod.Work;
        if (SimTime < EveningStart) return DayPeriod.Lunch;
        if (SimTime < NightStart) return DayPeriod.Evening;
        return DayPeriod.Night;
    }
}

public enum DayPeriod
{
    Morning,
    Work,
    Lunch,
    Evening,
    Night,
}
```

**Step 2: Verify build**

Build will fail (references PopulationSpawner and system classes that don't exist yet). That's expected — they're defined in subsequent tasks. If building incrementally, stub them out or build after Task 12.

**Step 3: Commit**

```bash
git add Simulation/SimulationManager.cs
git commit -m "Add SimulationManager ECS world bootstrap and day cycle"
```

---

### Task 9: Population spawner

Create person entities in the ECS world, assigning each to a residence and workplace.

**Files:**
- Create: `Simulation/PopulationSpawner.cs`

**Step 1: Write PopulationSpawner**

```csharp
using Arch.Core;
using Godot;

namespace NeonTransit.Simulation;

public static class PopulationSpawner
{
    public static void Spawn(World world, BuildingRegistry buildings, uint seed)
    {
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xP0PU;  // use valid hex, e.g. 0xBEEF

        int targetPop = 750; // midpoint of 500-1000

        // Distribute people across residential buildings.
        // Each person gets a random workplace.
        if (buildings.Residential.Count == 0 || buildings.Commercial.Count == 0)
        {
            GD.PrintErr("Cannot spawn population: no residential or commercial buildings.");
            return;
        }

        for (int i = 0; i < targetPop; i++)
        {
            int residenceIdx = rng.RandiRange(0, buildings.Residential.Count - 1);
            int workplaceIdx = rng.RandiRange(0, buildings.Commercial.Count - 1);

            int residenceId = buildings.Residential[residenceIdx];
            int workplaceId = buildings.Commercial[workplaceIdx];

            var homePos = buildings.All[residenceId].Position;

            world.Create(
                new Person
                {
                    ResidenceBuildingId = residenceId,
                    WorkplaceBuildingId = workplaceId,
                    Activity = ActivityState.AtHome,
                    ActivityStartTime = 0,
                },
                new SimPosition { Value = homePos },
                new SimVelocity { Value = Vector3.Zero }
            );
        }

        GD.Print($"Spawned {targetPop} people.");
    }
}
```

Note: `0xP0PU` is not valid hex — use something like `0xB00B` or `0xFACE`. The implementing agent must fix this.

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds (or wait until all systems are stubbed).

**Step 3: Commit**

```bash
git add Simulation/PopulationSpawner.cs
git commit -m "Add PopulationSpawner to create person entities"
```

---

### Task 10: ScheduleSystem

Triggers activity transitions when the day period changes. Adds `TravelIntent` to people who need to move.

**Files:**
- Create: `Simulation/Systems/ScheduleSystem.cs`

**Step 1: Write ScheduleSystem**

```csharp
using Arch.Core;
using Arch.Core.Extensions;
using Godot;

namespace NeonTransit.Simulation;

public class ScheduleSystem
{
    private readonly SimulationManager _sim;
    private DayPeriod _lastPeriod;
    private readonly RandomNumberGenerator _rng = new();

    public ScheduleSystem(SimulationManager sim)
    {
        _sim = sim;
        _lastPeriod = sim.CurrentPeriod();
    }

    public void Tick(float dt)
    {
        var period = _sim.CurrentPeriod();
        if (period == _lastPeriod) return;

        _lastPeriod = period;

        // On period change, dispatch travel intents to people
        var query = new QueryDescription().WithAll<Person, SimPosition>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref SimPosition pos) =>
        {
            // Stagger: random delay 0–2 sim-seconds (handled by adding intent with a delay marker)
            // For simplicity, we add the intent immediately — staggering is approximated
            // by the mode choice and pathfinding not being instant.

            switch (period)
            {
                case DayPeriod.Morning:
                    // Go to work
                    if (person.Activity == ActivityState.AtHome)
                    {
                        person.Activity = ActivityState.CommutingToWork;
                        AddTravelIntent(entity, person.ResidenceBuildingId, person.WorkplaceBuildingId);
                    }
                    break;

                case DayPeriod.Lunch:
                    // ~30% go to leisure during lunch
                    if (person.Activity == ActivityState.AtWork && _rng.Randf() < 0.3f)
                    {
                        int leisureId = PickRandomLeisure();
                        if (leisureId >= 0)
                        {
                            person.Activity = ActivityState.CommutingToLeisure;
                            AddTravelIntent(entity, person.WorkplaceBuildingId, leisureId);
                        }
                    }
                    break;

                case DayPeriod.Evening:
                    // Leave work → leisure or home
                    if (person.Activity == ActivityState.AtWork ||
                        person.Activity == ActivityState.AtLeisure)
                    {
                        if (_rng.Randf() < 0.4f)
                        {
                            int leisureId = PickRandomLeisure();
                            if (leisureId >= 0)
                            {
                                person.Activity = ActivityState.CommutingToLeisure;
                                int fromBuildingId = person.Activity == ActivityState.AtWork
                                    ? person.WorkplaceBuildingId : 0;
                                AddTravelIntent(entity, fromBuildingId, leisureId);
                            }
                        }
                        else
                        {
                            person.Activity = ActivityState.CommutingHome;
                            AddTravelIntent(entity, person.WorkplaceBuildingId, person.ResidenceBuildingId);
                        }
                    }
                    break;

                case DayPeriod.Night:
                    // Everyone goes home
                    if (person.Activity != ActivityState.AtHome &&
                        person.Activity != ActivityState.CommutingHome)
                    {
                        person.Activity = ActivityState.CommutingHome;
                        int fromId = person.Activity == ActivityState.AtWork
                            ? person.WorkplaceBuildingId
                            : person.ResidenceBuildingId; // best guess
                        AddTravelIntent(entity, fromId, person.ResidenceBuildingId);
                    }
                    break;
            }

            // Low probability of residence/workplace change (~1% per day, checked at morning)
            if (period == DayPeriod.Morning && _rng.Randf() < 0.01f)
            {
                if (_rng.Randf() < 0.5f && _sim.Buildings.Residential.Count > 1)
                {
                    person.ResidenceBuildingId = _sim.Buildings.Residential[
                        _rng.RandiRange(0, _sim.Buildings.Residential.Count - 1)];
                }
                else if (_sim.Buildings.Commercial.Count > 1)
                {
                    person.WorkplaceBuildingId = _sim.Buildings.Commercial[
                        _rng.RandiRange(0, _sim.Buildings.Commercial.Count - 1)];
                }
            }
        });
    }

    private void AddTravelIntent(Entity entity, int fromBuildingId, int toBuildingId)
    {
        var fromPos = _sim.Buildings.All[fromBuildingId].Position;
        var toPos = _sim.Buildings.All[toBuildingId].Position;

        entity.Add(new TravelIntent
        {
            DestinationBuildingId = toBuildingId,
            OriginNodeId = _sim.Graph.NearestNode(fromPos),
            DestinationNodeId = _sim.Graph.NearestNode(toPos),
        });
    }

    private int PickRandomLeisure()
    {
        if (_sim.Buildings.Leisure.Count == 0) return -1;
        return _sim.Buildings.Leisure[_rng.RandiRange(0, _sim.Buildings.Leisure.Count - 1)];
    }
}
```

Important: The implementing agent should verify that Arch's `entity.Add<T>()` API is used correctly for the installed version. Arch's API may differ between versions — check the package docs.

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/ScheduleSystem.cs
git commit -m "Add ScheduleSystem for day-period transitions"
```

---

### Task 11: ModeChoiceSystem

Decides walk vs drive for each person with a `TravelIntent`.

**Files:**
- Create: `Simulation/Systems/ModeChoiceSystem.cs`

**Step 1: Write ModeChoiceSystem**

```csharp
using Arch.Core;
using Arch.Core.Extensions;

namespace NeonTransit.Simulation;

public class ModeChoiceSystem
{
    private readonly SimulationManager _sim;

    public ModeChoiceSystem(SimulationManager sim) => _sim = sim;

    public void Tick(float dt)
    {
        var query = new QueryDescription().WithAll<Person, TravelIntent, SimPosition>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref TravelIntent intent, ref SimPosition pos) =>
        {
            // Estimate walk time (straight line)
            float walkTime = Pathfinder.EstimateWalkTime(
                _sim.Graph, intent.OriginNodeId, intent.DestinationNodeId);

            // Estimate drive time (A* with congestion)
            var drivePath = Pathfinder.FindPath(
                _sim.Graph, intent.OriginNodeId, intent.DestinationNodeId, _sim.Congestion);
            float driveTime = drivePath.Count > 0
                ? Pathfinder.EstimateTime(_sim.Graph, drivePath, _sim.Congestion)
                : float.MaxValue;

            TravelMode mode;
            List<int> routeEdges;

            if (walkTime <= driveTime || drivePath.Count == 0)
            {
                mode = TravelMode.Walking;
                routeEdges = new List<int>(); // walkers don't use road edges
            }
            else
            {
                mode = TravelMode.Driving;
                routeEdges = drivePath;
            }

            // Replace TravelIntent with Route
            entity.Remove<TravelIntent>();
            entity.Add(new Route
            {
                EdgeIds = routeEdges,
                CurrentEdgeIndex = 0,
                ProgressAlongEdge = 0,
                Mode = mode,
            });
        });
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/ModeChoiceSystem.cs
git commit -m "Add ModeChoiceSystem for walk/drive decision"
```

---

### Task 12: PathfindingSystem (stub — already handled by ModeChoiceSystem)

In the design, PathfindingSystem was a separate system. In practice, ModeChoiceSystem (Task 11) already computes paths. This task is a no-op unless we need deferred pathfinding later. Skip and move to CarSpawnSystem.

---

### Task 13: CarSpawnSystem

Spawns car entities when a person starts driving, despawns when they arrive.

**Files:**
- Create: `Simulation/Systems/CarSpawnSystem.cs`

**Step 1: Write CarSpawnSystem**

```csharp
using Arch.Core;
using Arch.Core.Extensions;
using Godot;

namespace NeonTransit.Simulation;

public class CarSpawnSystem
{
    private readonly SimulationManager _sim;

    public CarSpawnSystem(SimulationManager sim) => _sim = sim;

    public void Tick(float dt)
    {
        // Spawn cars for people who just started driving (have Route with Mode=Driving, no Car yet)
        var spawnQuery = new QueryDescription().WithAll<Person, Route, SimPosition>().WithNone<Car>();
        _sim.EcsWorld.Query(in spawnQuery, (Entity entity, ref Person person, ref Route route, ref SimPosition pos) =>
        {
            if (route.Mode != TravelMode.Driving) return;
            if (route.EdgeIds.Count == 0) return;

            var firstEdge = _sim.Graph.Edges[route.EdgeIds[0]];
            entity.Add(new Car
            {
                LaneIndex = 0,
                CurrentEdgeId = firstEdge.Id,
                Speed = 0,
            });
        });
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/CarSpawnSystem.cs
git commit -m "Add CarSpawnSystem for trip-based car spawning"
```

---

### Task 14: TrafficSystem — traffic light state

Manage traffic light cycling at signalised intersections.

**Files:**
- Create: `Simulation/Systems/TrafficLightController.cs`

**Step 1: Write TrafficLightController**

```csharp
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficLightController
{
    public struct LightState
    {
        public int NodeId;
        /// <summary>Which direction group is green (0 or 1). Alternates.</summary>
        public int GreenGroup;
        public float CycleTimer;
        public float CycleDuration;
    }

    public Dictionary<int, LightState> Lights { get; } = new();

    public void Init(RoadGraph graph, uint seed)
    {
        var rng = new Godot.RandomNumberGenerator();
        rng.Seed = seed ^ 0xLITE; // use valid hex, e.g. 0xCAFE

        for (int i = 0; i < graph.Nodes.Count; i++)
        {
            var node = graph.Nodes[i];
            if (!node.HasTrafficLight) continue;

            Lights[node.Id] = new LightState
            {
                NodeId = node.Id,
                GreenGroup = 0,
                CycleTimer = rng.RandfRange(0, 15f), // stagger start
                CycleDuration = rng.RandfRange(10f, 20f),
            };
        }
    }

    public void Tick(float dt)
    {
        var keys = new List<int>(Lights.Keys);
        foreach (int nodeId in keys)
        {
            var state = Lights[nodeId];
            state.CycleTimer += dt;
            if (state.CycleTimer >= state.CycleDuration)
            {
                state.CycleTimer -= state.CycleDuration;
                state.GreenGroup = 1 - state.GreenGroup;
            }
            Lights[nodeId] = state;
        }
    }

    /// <summary>
    /// Check if movement from a given edge into a node is allowed (green).
    /// Group 0 = horizontal edges, Group 1 = vertical edges (simplified).
    /// </summary>
    public bool IsGreen(int nodeId, int fromEdgeId, RoadGraph graph)
    {
        if (!Lights.TryGetValue(nodeId, out var state)) return true; // no light = always green

        var edge = graph.Edges[fromEdgeId];
        // Determine direction: horizontal (Z-aligned movement) vs vertical (X-aligned)
        var dir = edge.Direction;
        bool isHorizontal = Godot.Mathf.Abs(dir.X) > Godot.Mathf.Abs(dir.Z);
        int edgeGroup = isHorizontal ? 0 : 1;

        return edgeGroup == state.GreenGroup;
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/TrafficLightController.cs
git commit -m "Add TrafficLightController with cycling signals"
```

---

### Task 15: TrafficSystem — lane following, collision avoidance, overtaking

The main traffic simulation system. Handles car movement, lane discipline, and queuing.

**Files:**
- Create: `Simulation/Systems/TrafficSystem.cs`

**Step 1: Write TrafficSystem**

This is the most complex system. Key behaviours:
- Cars advance along their route edge by edge
- Cars check for vehicles ahead in the same lane and maintain following distance
- At intersections, cars check traffic light state and yield rules
- On multi-lane segments, cars can change lane to overtake if there's a gap
- Update congestion data based on car density per edge

```csharp
using Arch.Core;
using Arch.Core.Extensions;
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficSystem
{
    private readonly SimulationManager _sim;
    public TrafficLightController Lights { get; }

    private const float FollowDistance = 3.0f;     // min gap behind car ahead
    private const float BrakingDeceleration = 8.0f;
    private const float Acceleration = 4.0f;
    private const float OvertakeGap = 5.0f;

    public TrafficSystem(SimulationManager sim)
    {
        _sim = sim;
        Lights = new TrafficLightController();
    }

    public void InitLights(uint seed)
    {
        Lights.Init(_sim.Graph, seed);
    }

    public void Tick(float dt)
    {
        Lights.Tick(dt);
        UpdateCongestion();
        MoveCars(dt);
    }

    private void MoveCars(float dt)
    {
        var query = new QueryDescription().WithAll<Car, Route, SimPosition, SimVelocity>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Car car, ref Route route, ref SimPosition pos, ref SimVelocity vel) =>
        {
            if (route.EdgeIds.Count == 0) return;
            if (route.CurrentEdgeIndex >= route.EdgeIds.Count)
            {
                // Arrived — will be cleaned up by MovementSystem
                car.Speed = 0;
                vel.Value = Vector3.Zero;
                return;
            }

            int edgeId = route.EdgeIds[route.CurrentEdgeIndex];
            var edge = _sim.Graph.Edges[edgeId];

            // Target speed = edge speed limit
            float targetSpeed = edge.SpeedLimit;

            // Check traffic light at destination node
            if (route.ProgressAlongEdge > 0.8f)
            {
                if (!Lights.IsGreen(edge.ToNodeId, edgeId, _sim.Graph))
                {
                    targetSpeed = 0; // red light ahead — stop
                }
            }

            // TODO: Check for car ahead in same lane (collision avoidance)
            // This requires spatial queries — deferred to a follow-up refinement.
            // For now, cars drive at speed limit and stop at red lights.

            // Accelerate/decelerate toward target
            if (car.Speed < targetSpeed)
                car.Speed = Mathf.Min(car.Speed + Acceleration * dt, targetSpeed);
            else if (car.Speed > targetSpeed)
                car.Speed = Mathf.Max(car.Speed - BrakingDeceleration * dt, targetSpeed);

            // Advance along edge
            float distThisFrame = car.Speed * dt;
            route.ProgressAlongEdge += distThisFrame / edge.Length;

            if (route.ProgressAlongEdge >= 1.0f)
            {
                route.ProgressAlongEdge = 0;
                route.CurrentEdgeIndex++;
                if (route.CurrentEdgeIndex < route.EdgeIds.Count)
                {
                    car.CurrentEdgeId = route.EdgeIds[route.CurrentEdgeIndex];
                }
            }

            // Update world position
            float t = Mathf.Clamp(route.ProgressAlongEdge, 0, 1);
            var worldPos = edge.Start.Lerp(edge.End, t);

            // Offset to lane
            float laneOffset = GetLaneOffset(car.LaneIndex, edge.LanesForward);
            worldPos += edge.Perpendicular * laneOffset;

            pos.Value = worldPos;
            vel.Value = edge.Direction * car.Speed;
        });
    }

    private float GetLaneOffset(int laneIndex, int totalLanes)
    {
        // Lanes are on the right side of the road direction.
        // Lane 0 = rightmost, Lane 1 = next left.
        float laneWidth = 0.8f;
        float roadHalfWidth = totalLanes * laneWidth * 0.5f;
        return -roadHalfWidth + laneWidth * 0.5f + laneIndex * laneWidth;
    }

    private void UpdateCongestion()
    {
        // Count cars per edge, compute congestion multiplier.
        var carCounts = new int[_sim.Graph.Edges.Count];

        var query = new QueryDescription().WithAll<Car>();
        _sim.EcsWorld.Query(in query, (ref Car car) =>
        {
            if (car.CurrentEdgeId >= 0 && car.CurrentEdgeId < carCounts.Length)
                carCounts[car.CurrentEdgeId]++;
        });

        for (int i = 0; i < _sim.Congestion.Length; i++)
        {
            // Congestion: 1.0 at 0 cars, increases with density.
            // Simple model: each car adds 0.3 to congestion.
            _sim.Congestion[i] = 1.0f + carCounts[i] * 0.3f;
        }
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/TrafficSystem.cs
git commit -m "Add TrafficSystem with lane following, signals, and congestion"
```

---

### Task 16: MovementSystem — advance walkers and clean up arrived entities

Handles walking movement (straight-line toward destination) and removing `Route`/`Car` components when people arrive.

**Files:**
- Create: `Simulation/Systems/MovementSystem.cs`

**Step 1: Write MovementSystem**

```csharp
using Arch.Core;
using Arch.Core.Extensions;
using Godot;

namespace NeonTransit.Simulation;

public class MovementSystem
{
    private readonly SimulationManager _sim;
    private const float WalkSpeed = 1.4f; // ~5 km/h
    private const float ArrivalThreshold = 1.0f;

    public MovementSystem(SimulationManager sim) => _sim = sim;

    public void Tick(float dt)
    {
        MoveWalkers(dt);
        CleanupArrivals();
    }

    private void MoveWalkers(float dt)
    {
        var query = new QueryDescription().WithAll<Person, Route, SimPosition, SimVelocity>().WithNone<Car>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref Route route, ref SimPosition pos, ref SimVelocity vel) =>
        {
            if (route.Mode != TravelMode.Walking) return;

            // Walk straight toward destination node position
            int destNodeId = 0;
            if (route.EdgeIds.Count > 0 && route.CurrentEdgeIndex < route.EdgeIds.Count)
            {
                destNodeId = _sim.Graph.Edges[route.EdgeIds[route.CurrentEdgeIndex]].ToNodeId;
            }
            else
            {
                // No edges — walk toward destination building directly
                // The destination was stored in TravelIntent but we need it here.
                // For now, mark as arrived.
                route.CurrentEdgeIndex = route.EdgeIds.Count;
                return;
            }

            var target = _sim.Graph.Nodes[destNodeId].Position;
            var toTarget = target - pos.Value;
            float dist = toTarget.Length();

            if (dist < ArrivalThreshold)
            {
                route.CurrentEdgeIndex = route.EdgeIds.Count; // mark as arrived
                vel.Value = Vector3.Zero;
            }
            else
            {
                var dir = toTarget.Normalized();
                vel.Value = dir * WalkSpeed;
                pos.Value += vel.Value * dt;
            }
        });
    }

    private void CleanupArrivals()
    {
        // People who have completed their route: remove Route and Car, set activity to "at destination"
        var query = new QueryDescription().WithAll<Person, Route, SimPosition>();
        var toClean = new System.Collections.Generic.List<Entity>();

        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref Route route, ref SimPosition pos) =>
        {
            if (route.CurrentEdgeIndex >= route.EdgeIds.Count && route.Mode == TravelMode.Walking
                || route.CurrentEdgeIndex >= route.EdgeIds.Count && route.Mode == TravelMode.Driving)
            {
                toClean.Add(entity);
            }
        });

        foreach (var entity in toClean)
        {
            ref var person = ref entity.Get<Person>();

            // Set final activity
            switch (person.Activity)
            {
                case ActivityState.CommutingToWork:
                    person.Activity = ActivityState.AtWork;
                    // Snap to workplace position
                    ref var posW = ref entity.Get<SimPosition>();
                    posW.Value = _sim.Buildings.All[person.WorkplaceBuildingId].Position;
                    break;
                case ActivityState.CommutingToLeisure:
                    person.Activity = ActivityState.AtLeisure;
                    break;
                case ActivityState.CommutingHome:
                    person.Activity = ActivityState.AtHome;
                    ref var posH = ref entity.Get<SimPosition>();
                    posH.Value = _sim.Buildings.All[person.ResidenceBuildingId].Position;
                    break;
            }

            person.ActivityStartTime = _sim.SimTime;

            if (entity.Has<Car>()) entity.Remove<Car>();
            entity.Remove<Route>();
        }
    }
}
```

Note: Walking movement for people without road edges needs refinement. The implementing agent should ensure that when `route.EdgeIds` is empty (pure walker), the person walks directly toward the destination building's position. This requires storing the destination building position in the `Route` struct or keeping a `DestinationPosition` field. Add a `Vector3 DestinationPos` field to `Route` and populate it in `ModeChoiceSystem`.

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/MovementSystem.cs
git commit -m "Add MovementSystem for walkers and arrival cleanup"
```

---

### Task 17: RenderSyncSystem — visual node pools and position sync

Manages pools of capsule meshes (people) and box meshes (cars), syncs ECS positions to Godot transforms each frame.

**Files:**
- Create: `Simulation/Systems/RenderSyncSystem.cs`

**Step 1: Write RenderSyncSystem**

```csharp
using Arch.Core;
using Arch.Core.Extensions;
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class RenderSyncSystem
{
    private readonly SimulationManager _sim;

    // Person visuals: pooled capsule MeshInstance3D nodes
    private readonly List<MeshInstance3D> _personNodes = new();
    private int _activePersonCount;

    // Car visuals: pooled box MeshInstance3D nodes
    private readonly List<MeshInstance3D> _carNodes = new();
    private int _activeCarCount;

    // Materials
    private static readonly StandardMaterial3D MatCommuteWork = MakePersonMat(new Color(0.2f, 0.4f, 1.0f));   // blue
    private static readonly StandardMaterial3D MatCommuteLeisure = MakePersonMat(new Color(0.0f, 1.0f, 0.4f)); // green
    private static readonly StandardMaterial3D MatCommuteHome = MakePersonMat(new Color(1.0f, 0.9f, 0.2f));    // yellow
    private static readonly StandardMaterial3D MatStationary = MakePersonMat(new Color(0.3f, 0.3f, 0.3f));     // grey

    private static readonly CapsuleMesh PersonMesh = new() { Radius = 0.2f, Height = 0.5f };
    private static readonly BoxMesh CarMesh = new() { Size = new Vector3(1.0f, 0.6f, 2.0f) };

    public RenderSyncSystem(SimulationManager sim) => _sim = sim;

    public void Tick(float dt)
    {
        SyncPeople();
        SyncCars();
    }

    private void SyncPeople()
    {
        int index = 0;
        var query = new QueryDescription().WithAll<Person, SimPosition>();
        _sim.EcsWorld.Query(in query, (ref Person person, ref SimPosition pos) =>
        {
            var node = GetOrCreatePersonNode(index);
            node.Position = pos.Value + Vector3.Up * 0.25f; // lift capsule above ground
            node.Visible = true;

            // Colour by activity
            node.MaterialOverride = person.Activity switch
            {
                ActivityState.CommutingToWork => MatCommuteWork,
                ActivityState.CommutingToLeisure => MatCommuteLeisure,
                ActivityState.CommutingHome => MatCommuteHome,
                _ => MatStationary,
            };

            index++;
        });

        _activePersonCount = index;

        // Hide unused pool nodes
        for (int i = index; i < _personNodes.Count; i++)
            _personNodes[i].Visible = false;
    }

    private void SyncCars()
    {
        int index = 0;
        var query = new QueryDescription().WithAll<Car, SimPosition>();
        _sim.EcsWorld.Query(in query, (ref Car car, ref SimPosition pos) =>
        {
            var node = GetOrCreateCarNode(index);
            node.Position = pos.Value + Vector3.Up * 0.3f;
            node.Visible = true;

            // Orient car along road direction
            int edgeId = car.CurrentEdgeId;
            if (edgeId >= 0 && edgeId < _sim.Graph.Edges.Count)
            {
                var edge = _sim.Graph.Edges[edgeId];
                var lookDir = edge.Direction;
                if (lookDir.LengthSquared() > 0.001f)
                {
                    node.LookAt(node.Position + lookDir, Vector3.Up);
                }
            }

            index++;
        });

        _activeCarCount = index;

        for (int i = index; i < _carNodes.Count; i++)
            _carNodes[i].Visible = false;
    }

    private MeshInstance3D GetOrCreatePersonNode(int index)
    {
        while (_personNodes.Count <= index)
        {
            var node = new MeshInstance3D { Mesh = PersonMesh };
            _sim.PeopleVisuals.AddChild(node);
            _personNodes.Add(node);
        }
        return _personNodes[index];
    }

    private MeshInstance3D GetOrCreateCarNode(int index)
    {
        while (_carNodes.Count <= index)
        {
            var accent = NeonMaterials.PaletteColor(_carNodes.Count);
            var mat = NeonMaterials.BuildingEdge(accent);
            var node = new MeshInstance3D { Mesh = CarMesh, MaterialOverride = mat };
            _sim.CarVisuals.AddChild(node);
            _carNodes.Add(node);
        }
        return _carNodes[index];
    }

    private static StandardMaterial3D MakePersonMat(Color c)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = c,
            EmissionEnabled = true,
            Emission = c,
            EmissionEnergyMultiplier = 1.5f,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };
    }
}
```

**Step 2: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add Simulation/Systems/RenderSyncSystem.cs
git commit -m "Add RenderSyncSystem with person and car visual pools"
```

---

### Task 18: Wire SimulationManager into CityGenerator and Main

Connect everything: CityGenerator builds the road graph and building registry, creates SimulationManager, and kicks off the simulation.

**Files:**
- Modify: `CityGenerator.cs`
- Modify: `Main.cs`

**Step 1: Update CityGenerator**

After the existing generation passes, add:

```csharp
// After building pass:
using NeonTransit.Simulation;

// Add to Generate() method, after buildings:
var graph = RoadGraphBuilder.Build(roads, noise, TerrainHeightScale, seed);

// Pedestrian paths
var pedPaths = PedestrianPathGenerator.Generate(buildingRegistry, graph);
AddChild(PedestrianPathGenerator.Render(pedPaths));

// Store for SimulationManager
Graph = graph;
BuildingRegistry = buildingRegistry;
```

Add public properties:
```csharp
public RoadGraph? Graph { get; private set; }
public BuildingRegistry? BuildingRegistry { get; private set; }
```

The implementing agent needs to:
1. Add `using NeonTransit.Simulation;` to `CityGenerator.cs`
2. Create a `BuildingRegistry` before calling `BuildingGenerator.Generate`, pass it in
3. After generation, build the road graph and ped paths
4. Store graph and registry as public properties

**Step 2: Update Main.cs**

After `_cityGenerator.Generate(seed)`, create and add a `SimulationManager`:

```csharp
// In GenerateCity method, after _cityGenerator.Generate(seed):
if (_simulationManager != null)
{
    _simulationManager.QueueFree();
}

_simulationManager = new SimulationManager { Name = "SimulationRoot" };
AddChild(_simulationManager);
_simulationManager.Init(
    _cityGenerator.Graph!,
    _cityGenerator.BuildingRegistry!,
    seed);

// Init traffic lights
_simulationManager.GetTrafficSystem().InitLights(seed);
```

The implementing agent needs to expose `TrafficSystem` from `SimulationManager` or call `InitLights` internally in `SimulationManager.Init`.

**Step 3: Verify build and run**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path . --quit-after 5`
Expected: city generates, small capsules appear at building positions representing people. After a few seconds (when morning triggers), some should start moving.

**Step 4: Commit**

```bash
git add CityGenerator.cs Main.cs
git commit -m "Wire SimulationManager into city generation pipeline"
```

---

### Task 19: Traffic light rendering

Render small emissive dots at signalised intersections.

**Files:**
- Create: `Simulation/TrafficLightRenderer.cs`

**Step 1: Write TrafficLightRenderer**

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficLightRenderer
{
    private readonly List<(MeshInstance3D mesh, int nodeId)> _lights = new();
    private static readonly SphereMesh LightMesh = new() { Radius = 0.3f, Height = 0.6f };

    private static readonly StandardMaterial3D RedMat = new()
    {
        AlbedoColor = new Color(1, 0, 0),
        EmissionEnabled = true,
        Emission = new Color(1, 0, 0),
        EmissionEnergyMultiplier = 3.0f,
        ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
    };

    private static readonly StandardMaterial3D GreenMat = new()
    {
        AlbedoColor = new Color(0, 1, 0),
        EmissionEnabled = true,
        Emission = new Color(0, 1, 0),
        EmissionEnergyMultiplier = 3.0f,
        ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
    };

    public Node3D CreateVisuals(RoadGraph graph)
    {
        var root = new Node3D { Name = "TrafficLights" };

        for (int i = 0; i < graph.Nodes.Count; i++)
        {
            var node = graph.Nodes[i];
            if (!node.HasTrafficLight) continue;

            var mesh = new MeshInstance3D
            {
                Mesh = LightMesh,
                Position = node.Position + Vector3.Up * 2.5f,
            };
            root.AddChild(mesh);
            _lights.Add((mesh, node.Id));
        }

        return root;
    }

    public void Update(TrafficLightController controller, RoadGraph graph)
    {
        foreach (var (mesh, nodeId) in _lights)
        {
            if (controller.Lights.TryGetValue(nodeId, out var state))
            {
                // Show green for group 0 (arbitrary visual choice)
                mesh.MaterialOverride = state.GreenGroup == 0 ? GreenMat : RedMat;
            }
        }
    }
}
```

**Step 2: Wire into SimulationManager**

Add a `TrafficLightRenderer` field, create visuals in `Init`, call `Update` in `_Process` after system ticks.

**Step 3: Verify build**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 4: Commit**

```bash
git add Simulation/TrafficLightRenderer.cs Simulation/SimulationManager.cs
git commit -m "Add traffic light rendering with red/green indicators"
```

---

### Task 20: Debug UI — time controls and stats

Add time display, speed controls (pause/1x/2x/4x), and population stats.

**Files:**
- Modify: `CityUI.cs`

**Step 1: Extend CityUI**

Add to `CityUI._Ready`:
- A top-right panel with:
  - Current day period label
  - Speed buttons: Pause | 1x | 2x | 4x
  - Population stats: "750 people | 120 driving | 80 walking | 550 stationary"

Add public methods:
- `UpdateSimInfo(DayPeriod period, float simTime, int totalPeople, int driving, int walking)`
- Speed button signals that Main can connect to SimulationManager.TimeScale/Paused

The implementing agent should add these UI elements using the same pattern as the existing generate button (programmatic Godot Control creation in `_Ready`).

**Step 2: Wire Main.cs**

In `Main._Process`, read stats from SimulationManager and call `_ui.UpdateSimInfo(...)`.

**Step 3: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path .`
Expected: top-right shows day period and stats. Speed buttons change simulation speed.

**Step 4: Commit**

```bash
git add CityUI.cs Main.cs
git commit -m "Add debug UI with time controls and population stats"
```

---

### Task 21: Debug UI — click person to show route

Click on a person capsule to highlight their route and show info.

**Files:**
- Modify: `CityUI.cs`
- Modify: `Main.cs` or `SimulationManager.cs`

**Step 1: Add raycasting in CameraRig or Main**

On mouse click, raycast from camera into the scene. If it hits a person capsule mesh, identify the person entity and display their route.

The implementing agent should:
1. Add `_UnhandledInput` handling in Main for left-click
2. Use `Camera3D.ProjectRay` and `PhysicsDirectSpaceState3D.IntersectRay` to find clicked mesh
3. Match the mesh to a person pool index via the RenderSyncSystem
4. Pass info to CityUI for display

**Step 2: Route highlight rendering**

When a person is selected, draw their route as a bright coloured line (series of connected edge segments) using `ImmediateMesh` or line geometry.

**Step 3: Info panel**

Show in a small panel:
- Home building ID
- Workplace building ID  
- Current activity
- Current destination
- Travel mode (walking/driving)

**Step 4: Verify**

Run game. Click a moving capsule. Route should highlight on roads. Info panel shows details.

**Step 5: Commit**

```bash
git add CityUI.cs Main.cs Simulation/SimulationManager.cs
git commit -m "Add click-to-inspect person with route highlight"
```

---

### Task 22: Congestion heatmap overlay

Toggle-able road congestion overlay — green (free) to red (jammed).

**Files:**
- Create: `Simulation/CongestionOverlay.cs`
- Modify: `CityUI.cs`

**Step 1: Write CongestionOverlay**

Creates semi-transparent quad strips over each road segment, coloured by congestion value. Updated each frame from `SimulationManager.Congestion[]`.

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class CongestionOverlay
{
    private readonly List<MeshInstance3D> _segments = new();
    private bool _visible;

    public Node3D CreateOverlay(RoadGraph graph)
    {
        var root = new Node3D { Name = "CongestionOverlay" };

        // Create one quad per edge (only forward edges to avoid doubling)
        for (int i = 0; i < graph.Edges.Count; i += 2) // skip reverse edges
        {
            var edge = graph.Edges[i];
            var st = new SurfaceTool();
            st.Begin(Mesh.PrimitiveType.Triangles);

            float halfWidth = 1.0f;
            float elev = 0.15f;
            var perp = edge.Perpendicular;

            var a = edge.Start + perp * halfWidth + Vector3.Up * elev;
            var b = edge.Start - perp * halfWidth + Vector3.Up * elev;
            var c = edge.End - perp * halfWidth + Vector3.Up * elev;
            var d = edge.End + perp * halfWidth + Vector3.Up * elev;

            st.SetNormal(Vector3.Up);
            st.AddVertex(a);
            st.SetNormal(Vector3.Up);
            st.AddVertex(b);
            st.SetNormal(Vector3.Up);
            st.AddVertex(c);
            st.SetNormal(Vector3.Up);
            st.AddVertex(a);
            st.SetNormal(Vector3.Up);
            st.AddVertex(c);
            st.SetNormal(Vector3.Up);
            st.AddVertex(d);

            var mat = new StandardMaterial3D
            {
                AlbedoColor = new Color(0, 1, 0, 0.3f),
                EmissionEnabled = true,
                Emission = new Color(0, 1, 0),
                EmissionEnergyMultiplier = 1.0f,
                Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
                ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
            };
            st.SetMaterial(mat);

            var mesh = new MeshInstance3D { Mesh = st.Commit(), MaterialOverride = mat };
            root.AddChild(mesh);
            _segments.Add(mesh);
        }

        root.Visible = false;
        return root;
    }

    public void SetVisible(bool visible)
    {
        _visible = visible;
        foreach (var seg in _segments)
            seg.GetParent().Set("visible", visible);
    }

    public void Update(float[] congestion)
    {
        if (!_visible) return;

        for (int i = 0; i < _segments.Count && i * 2 < congestion.Length; i++)
        {
            float c = congestion[i * 2]; // forward edge
            // Map congestion 1.0..5.0 → green..red
            float t = Mathf.Clamp((c - 1.0f) / 4.0f, 0, 1);
            var color = new Color(t, 1.0f - t, 0, 0.3f);

            if (_segments[i].MaterialOverride is StandardMaterial3D mat)
            {
                mat.AlbedoColor = color;
                mat.Emission = new Color(t, 1.0f - t, 0);
            }
        }
    }
}
```

**Step 2: Add toggle button to CityUI**

Add a "Congestion" toggle button. Wire it to `CongestionOverlay.SetVisible`.

**Step 3: Verify**

Run game. Click Congestion toggle. Roads should show green overlay, turning red where cars are dense.

**Step 4: Commit**

```bash
git add Simulation/CongestionOverlay.cs CityUI.cs Simulation/SimulationManager.cs
git commit -m "Add toggleable congestion heatmap overlay"
```

---

### Task 23: Collision avoidance refinement

Add spatial queries for car-ahead detection in `TrafficSystem`. Cars should slow down behind slower/stopped cars.

**Files:**
- Modify: `Simulation/Systems/TrafficSystem.cs`

**Step 1: Build per-edge car lists**

Before `MoveCars`, build a `Dictionary<int, List<(Entity, float progress)>>` of cars per edge. In `MoveCars`, for each car, check if there's a car ahead in the same lane on the same edge with `progress > this.progress` and `progress - this.progress < FollowDistance / edge.Length`. If so, clamp target speed to the car ahead's speed or 0.

**Step 2: Overtaking on multi-lane edges**

If stuck behind a slower car on an edge with `LanesForward > 1`, check the adjacent lane for a gap (no car within `OvertakeGap`). If clear, change `car.LaneIndex`.

**Step 3: Verify**

Run game. Observe cars queueing at red lights and behind slow cars. On arterials, some should change lanes to pass.

**Step 4: Commit**

```bash
git add Simulation/Systems/TrafficSystem.cs
git commit -m "Add car collision avoidance and lane-change overtaking"
```

---

### Task 24: Final integration test and polish

**Step 1: Full build**

Run: `dotnet build NeonTransit.sln`
Expected: zero errors, zero warnings.

**Step 2: Run the game**

Run: `godot --path .`

Verify:
- City generates with buildings, roads, pedestrian paths
- People capsules appear at buildings
- After morning period, people start moving (walking = direct, driving = on roads)
- Cars follow lanes, stop at red lights, queue behind each other
- Congestion overlay works
- Click person shows route + info
- Speed controls work (pause/1x/2x/4x)
- Traffic jams form organically during rush hour

**Step 3: Commit final state**

```bash
git add -A
git commit -m "v0.2: Autonomous city life with people, traffic, and debug UI"
```
