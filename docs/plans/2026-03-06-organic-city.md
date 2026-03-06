# Organic City Generator Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the grid-based city layout with an organic district-driven road network on heightmap terrain, with water, trees, and configurable city size.

**Architecture:** New road generation pipeline: Poisson disk sampling places district seeds, a constrained neighbour graph plus perimeter links selects arterial connections, a junction-resolution pass turns geometric crossings into real graph nodes, and local streets branch from parent-road headings instead of district centres. Buildings scatter along roads by proximity. Trees fill open space via `MultiMeshInstance3D`. Water is a flat plane at a configurable height threshold. The `RoadGraph` and `PedestrianGraph` data models don't change; only how they're populated.

> **Update (post-implementation):** Tasks 13-18 below revise the first organic-road pass after visual review. The core fixes are constrained arterial topology, explicit junction resolution, local branching driven by parent-road headings, quieter local-road rendering, chain-only smoothing, and capped pedestrian access edges.

**Tech Stack:** Godot 4 C#, FastNoiseLite (already in project), xUnit for pure algorithm tests.

---

## Progress

- [x] Task 1: Poisson Disk Sampling Utility
- [x] Task 2: Minimum Spanning Tree Utility
- [x] Task 3: District Seed Generator
- [x] Task 4: Organic Road Network Generator
- [x] Task 5: Water Plane
- [x] Task 6: Tree Generator
- [x] Task 7: Adapt RoadGraphBuilder for Organic Roads
- [x] Task 8: Adapt BuildingGenerator for Road Proximity Scatter
- [x] Task 9: Wire CityGenerator to New Pipeline
- [x] Task 10: Camera Adjustment
- [x] Task 11: Delete Old RoadGenerator
- [x] Task 12: Integration Test — Build + Run + Capture
- [x] Task 13: Constrain Arterial Topology To Nearby Districts
- [x] Task 14: Resolve Geometric Crossings Into Real Junctions
- [x] Task 15: Rewrite Local Branching Around Parent-Road Headings
- [x] Task 16: Quiet Local-Road Rendering
- [x] Task 17: Smooth Only Degree-2 Road Chains
- [x] Task 18: Cap Pedestrian Building-Access Edge Distance

---

### Task 1: Poisson Disk Sampling Utility

Pure algorithm, no Godot dependency. This gets used for district seeds, building spacing, and tree placement.

**Files:**
- Create: `Simulation/PoissonDiskSampler.cs`
- Create: `Tests/PoissonDiskSamplerTests.cs`

**Step 1: Write the failing test**

In `Tests/PoissonDiskSamplerTests.cs`:

```csharp
using Xunit;
using NeonTransit.Simulation;
using System.Linq;

namespace NeonTransit.Tests;

public class PoissonDiskSamplerTests
{
    [Fact]
    public void AllPointsRespectMinimumDistance()
    {
        var points = PoissonDiskSampler.Sample(
            width: 100f, height: 100f, minDistance: 10f, seed: 42);

        Assert.True(points.Count > 0, "Should produce at least one point");

        for (int i = 0; i < points.Count; i++)
        {
            for (int j = i + 1; j < points.Count; j++)
            {
                float dx = points[i].X - points[j].X;
                float dy = points[i].Y - points[j].Y;
                float dist = MathF.Sqrt(dx * dx + dy * dy);
                Assert.True(dist >= 10f - 0.001f,
                    $"Points {i} and {j} too close: {dist:F3}");
            }
        }
    }

    [Fact]
    public void AllPointsInsideBounds()
    {
        var points = PoissonDiskSampler.Sample(
            width: 50f, height: 80f, minDistance: 5f, seed: 123);

        foreach (var p in points)
        {
            Assert.InRange(p.X, 0f, 50f);
            Assert.InRange(p.Y, 0f, 80f);
        }
    }

    [Fact]
    public void DeterministicWithSameSeed()
    {
        var a = PoissonDiskSampler.Sample(width: 100f, height: 100f, minDistance: 10f, seed: 99);
        var b = PoissonDiskSampler.Sample(width: 100f, height: 100f, minDistance: 10f, seed: 99);

        Assert.Equal(a.Count, b.Count);
        for (int i = 0; i < a.Count; i++)
        {
            Assert.Equal(a[i].X, b[i].X, precision: 5);
            Assert.Equal(a[i].Y, b[i].Y, precision: 5);
        }
    }

    [Fact]
    public void RejectFilterExcludesPoints()
    {
        // Reject everything in the top-right quadrant.
        var points = PoissonDiskSampler.Sample(
            width: 100f, height: 100f, minDistance: 10f, seed: 42,
            reject: p => p.X > 50f && p.Y > 50f);

        foreach (var p in points)
        {
            Assert.False(p.X > 50f && p.Y > 50f,
                $"Point ({p.X:F1}, {p.Y:F1}) should have been rejected");
        }
    }
}
```

**Step 2: Run test to verify it fails**

Run: `dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~PoissonDiskSampler" -v m`
Expected: Build error, `PoissonDiskSampler` doesn't exist.

**Step 3: Write minimal implementation**

In `Simulation/PoissonDiskSampler.cs`:

```csharp
using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

/// <summary>
/// Bridson's algorithm for Poisson disk sampling in 2D.
/// No Godot dependency — uses plain floats.
/// </summary>
public static class PoissonDiskSampler
{
    public struct Point2D
    {
        public float X, Y;
        public Point2D(float x, float y) { X = x; Y = y; }
    }

    /// <param name="width">Sampling area width (0..width).</param>
    /// <param name="height">Sampling area height (0..height).</param>
    /// <param name="minDistance">Minimum separation between points.</param>
    /// <param name="seed">RNG seed for determinism.</param>
    /// <param name="reject">Optional filter: return true to reject a candidate.</param>
    /// <param name="maxCandidates">Candidates per active point (default 30).</param>
    public static List<Point2D> Sample(
        float width, float height, float minDistance, uint seed,
        Func<Point2D, bool>? reject = null,
        int maxCandidates = 30)
    {
        var rng = new Random((int)seed);
        float cellSize = minDistance / MathF.Sqrt(2f);
        int gridW = (int)MathF.Ceiling(width / cellSize);
        int gridH = (int)MathF.Ceiling(height / cellSize);
        var grid = new int[gridW * gridH];
        Array.Fill(grid, -1);

        var points = new List<Point2D>();
        var active = new List<int>();

        // Seed point.
        var first = new Point2D(
            (float)(rng.NextDouble() * width),
            (float)(rng.NextDouble() * height));

        if (reject != null && reject(first))
        {
            // Try a few times to find a valid seed.
            for (int attempt = 0; attempt < 100; attempt++)
            {
                first = new Point2D(
                    (float)(rng.NextDouble() * width),
                    (float)(rng.NextDouble() * height));
                if (!reject(first)) break;
            }
        }

        points.Add(first);
        active.Add(0);
        int gx = (int)(first.X / cellSize);
        int gy = (int)(first.Y / cellSize);
        if (gx >= 0 && gx < gridW && gy >= 0 && gy < gridH)
            grid[gy * gridW + gx] = 0;

        while (active.Count > 0)
        {
            int idx = rng.Next(active.Count);
            var point = points[active[idx]];
            bool found = false;

            for (int k = 0; k < maxCandidates; k++)
            {
                float angle = (float)(rng.NextDouble() * Math.PI * 2);
                float r = minDistance + (float)(rng.NextDouble() * minDistance);
                var candidate = new Point2D(
                    point.X + MathF.Cos(angle) * r,
                    point.Y + MathF.Sin(angle) * r);

                if (candidate.X < 0 || candidate.X > width ||
                    candidate.Y < 0 || candidate.Y > height)
                    continue;

                if (reject != null && reject(candidate))
                    continue;

                int cx = (int)(candidate.X / cellSize);
                int cy = (int)(candidate.Y / cellSize);

                if (!IsFarEnough(candidate, cx, cy, grid, gridW, gridH, points, minDistance))
                    continue;

                int newIdx = points.Count;
                points.Add(candidate);
                active.Add(newIdx);
                grid[cy * gridW + cx] = newIdx;
                found = true;
                break;
            }

            if (!found)
                active.RemoveAt(idx);
        }

        return points;
    }

    private static bool IsFarEnough(
        Point2D candidate, int cx, int cy,
        int[] grid, int gridW, int gridH,
        List<Point2D> points, float minDist)
    {
        float minDistSq = minDist * minDist;
        for (int dy = -2; dy <= 2; dy++)
        {
            for (int dx = -2; dx <= 2; dx++)
            {
                int nx = cx + dx;
                int ny = cy + dy;
                if (nx < 0 || nx >= gridW || ny < 0 || ny >= gridH)
                    continue;

                int idx = grid[ny * gridW + nx];
                if (idx < 0) continue;

                float ddx = candidate.X - points[idx].X;
                float ddy = candidate.Y - points[idx].Y;
                if (ddx * ddx + ddy * ddy < minDistSq)
                    return false;
            }
        }
        return true;
    }
}
```

**Step 4: Add project reference to test project**

The test project needs to reference the main project to access `PoissonDiskSampler`. Add to `Tests/NeonTransit.Tests.csproj`:

```xml
<ItemGroup>
    <ProjectReference Include="..\NeonTransit.csproj" />
</ItemGroup>
```

Wait: the main project targets Godot which means it depends on `GodotSharp`. The test project targets plain .NET. This means **we can't directly reference the main project from the test project**.

Instead, the pure-algorithm types (`PoissonDiskSampler`, MST) should live in the test project too, or we accept that tests run via `dotnet test` can only test code that doesn't use Godot types.

**Revised approach:** Put `PoissonDiskSampler` in a form that compiles in both projects. Since the struct uses plain `float` and `System` types, create the file in `Simulation/` and conditionally include it in the test project via a file link.

Actually, the simplest approach: the test project file-links to the source file.

Add to `Tests/NeonTransit.Tests.csproj`:
```xml
<ItemGroup>
    <Compile Include="..\Simulation\PoissonDiskSampler.cs" Link="PoissonDiskSampler.cs" />
</ItemGroup>
```

**Step 5: Run test to verify it passes**

Run: `dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~PoissonDiskSampler" -v m`
Expected: 4 tests PASS.

**Step 6: Commit**

```bash
git add Simulation/PoissonDiskSampler.cs Tests/PoissonDiskSamplerTests.cs Tests/NeonTransit.Tests.csproj
git commit -m "feat: add Poisson disk sampling utility with tests"
```

---

### Task 2: Minimum Spanning Tree Utility

Pure algorithm for connecting district seeds. Uses Kruskal's algorithm with union-find.

**Files:**
- Create: `Simulation/GraphAlgorithms.cs`
- Create: `Tests/GraphAlgorithmsTests.cs`

**Step 1: Write the failing test**

In `Tests/GraphAlgorithmsTests.cs`:

```csharp
using Xunit;
using NeonTransit.Simulation;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Tests;

public class GraphAlgorithmsTests
{
    [Fact]
    public void MstConnectsAllNodes()
    {
        // Triangle: 3 nodes, 3 edges.
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(1, 2, 2.0f),
            new(0, 2, 3.0f),
        };

        var mst = GraphAlgorithms.MinimumSpanningTree(3, edges);

        // MST of 3 nodes has exactly 2 edges.
        Assert.Equal(2, mst.Count);

        // Should pick the two cheapest: (0,1,1) and (1,2,2).
        Assert.Contains(mst, e => e.From == 0 && e.To == 1);
        Assert.Contains(mst, e => e.From == 1 && e.To == 2);
    }

    [Fact]
    public void MstPlusExtraEdgesAddsLoops()
    {
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(1, 2, 2.0f),
            new(0, 2, 3.0f),
            new(2, 3, 1.5f),
            new(1, 3, 4.0f),
        };

        var result = GraphAlgorithms.MstPlusExtraEdges(4, edges, 0.5f, seed: 42);

        // At least MST edges (3 for 4 nodes).
        Assert.True(result.Count >= 3);
        // Should have some extra edges (probabilistic, but 50% of 2 remaining = ~1).
    }

    [Fact]
    public void MstHandlesDisconnectedComponents()
    {
        // Two disconnected pairs.
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(2, 3, 2.0f),
        };

        var mst = GraphAlgorithms.MinimumSpanningTree(4, edges);

        // Can only connect within components.
        Assert.Equal(2, mst.Count);
    }
}
```

**Step 2: Run test to verify it fails**

Run: `dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~GraphAlgorithms" -v m`
Expected: Build error.

**Step 3: Write minimal implementation**

In `Simulation/GraphAlgorithms.cs`:

```csharp
using System;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Simulation;

public static class GraphAlgorithms
{
    public readonly record struct WeightedEdge(int From, int To, float Weight);

    /// <summary>Kruskal's MST. Returns N-1 edges (or fewer if graph is disconnected).</summary>
    public static List<WeightedEdge> MinimumSpanningTree(int nodeCount, List<WeightedEdge> edges)
    {
        var sorted = edges.OrderBy(e => e.Weight).ToList();
        var parent = new int[nodeCount];
        var rank = new int[nodeCount];
        for (int i = 0; i < nodeCount; i++) parent[i] = i;

        var result = new List<WeightedEdge>();
        foreach (var edge in sorted)
        {
            int rootA = Find(parent, edge.From);
            int rootB = Find(parent, edge.To);
            if (rootA == rootB) continue;

            result.Add(edge);
            Union(parent, rank, rootA, rootB);
            if (result.Count == nodeCount - 1) break;
        }
        return result;
    }

    /// <summary>MST + a fraction of remaining edges for loops.</summary>
    public static List<WeightedEdge> MstPlusExtraEdges(
        int nodeCount, List<WeightedEdge> edges, float extraFraction, uint seed)
    {
        var mst = MinimumSpanningTree(nodeCount, edges);
        var mstSet = new HashSet<(int, int)>();
        foreach (var e in mst)
        {
            mstSet.Add((Math.Min(e.From, e.To), Math.Max(e.From, e.To)));
        }

        var remaining = edges
            .Where(e =>
            {
                var key = (Math.Min(e.From, e.To), Math.Max(e.From, e.To));
                return !mstSet.Contains(key);
            })
            .OrderBy(e => e.Weight)
            .ToList();

        var rng = new Random((int)seed);
        var result = new List<WeightedEdge>(mst);
        foreach (var edge in remaining)
        {
            if (rng.NextDouble() < extraFraction)
                result.Add(edge);
        }
        return result;
    }

    private static int Find(int[] parent, int x)
    {
        while (parent[x] != x)
        {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    }

    private static void Union(int[] parent, int[] rank, int a, int b)
    {
        if (rank[a] < rank[b]) (a, b) = (b, a);
        parent[b] = a;
        if (rank[a] == rank[b]) rank[a]++;
    }
}
```

**Step 4: Add file link**

Add to `Tests/NeonTransit.Tests.csproj`:
```xml
<Compile Include="..\Simulation\GraphAlgorithms.cs" Link="GraphAlgorithms.cs" />
```

**Step 5: Run tests**

Run: `dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~GraphAlgorithms" -v m`
Expected: 3 tests PASS.

**Step 6: Commit**

```bash
git add Simulation/GraphAlgorithms.cs Tests/GraphAlgorithmsTests.cs Tests/NeonTransit.Tests.csproj
git commit -m "feat: add MST and graph algorithm utilities with tests"
```

---

### Task 3: District Seed Generator

Uses Poisson disk to place district centres, assigns types based on distance from city centre. Depends on Godot (`Vector3`, `FastNoiseLite`) so no unit tests; verified via build + visual.

**Files:**
- Create: `Simulation/DistrictGenerator.cs`

**Step 1: Implement**

In `Simulation/DistrictGenerator.cs`:

```csharp
using Godot;
using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum DistrictType
{
    Downtown,
    Residential,
    Commercial,
    Industrial,
    Leisure,
}

public struct District
{
    public int Id;
    public Vector3 Position;
    public DistrictType Type;
    public float Radius; // influence radius for building density/branching
}

public static class DistrictGenerator
{
    /// <summary>
    /// Place district seeds across the city using Poisson disk sampling.
    /// </summary>
    /// <param name="citySize">City width/depth.</param>
    /// <param name="minDistrictSpacing">Minimum distance between district centres.</param>
    /// <param name="seed">RNG seed.</param>
    /// <param name="noise">Terrain noise for height sampling.</param>
    /// <param name="heightScale">Terrain height scale.</param>
    /// <param name="waterLevel">Height below which terrain is underwater.</param>
    /// <param name="maxSlopeForDistrict">Max terrain slope (approx) for placing a district.</param>
    public static List<District> Generate(
        float citySize, float minDistrictSpacing, uint seed,
        FastNoiseLite noise, float heightScale, float waterLevel,
        float maxSlopeForDistrict = 0.4f)
    {
        float halfSize = citySize / 2f;
        float maxDist = halfSize * 0.8f;

        var rawPoints = PoissonDiskSampler.Sample(
            width: citySize,
            height: citySize,
            minDistance: minDistrictSpacing,
            seed: seed ^ 0xD157,
            reject: p =>
            {
                // Convert from sampling space [0..citySize] to world space [-half..+half].
                float wx = p.X - halfSize;
                float wz = p.Y - halfSize;
                float h = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz);
                if (h < waterLevel) return true;

                // Rough slope check: sample 4 neighbours.
                float step = 2f;
                float h1 = TerrainGenerator.SampleHeight(noise, heightScale, wx + step, wz);
                float h2 = TerrainGenerator.SampleHeight(noise, heightScale, wx - step, wz);
                float h3 = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz + step);
                float h4 = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz - step);
                float slope = (MathF.Abs(h1 - h2) + MathF.Abs(h3 - h4)) / (4f * step);
                return slope > maxSlopeForDistrict;
            });

        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xD158;

        var districts = new List<District>();
        for (int i = 0; i < rawPoints.Count; i++)
        {
            float wx = rawPoints[i].X - halfSize;
            float wz = rawPoints[i].Y - halfSize;
            float y = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz);
            float distFromCentre = MathF.Sqrt(wx * wx + wz * wz);

            var type = ChooseDistrictType(rng, distFromCentre, maxDist);

            districts.Add(new District
            {
                Id = i,
                Position = new Vector3(wx, y, wz),
                Type = type,
                Radius = minDistrictSpacing * 0.4f,
            });
        }

        return districts;
    }

    private static DistrictType ChooseDistrictType(
        RandomNumberGenerator rng, float distFromCentre, float maxDist)
    {
        float ratio = maxDist > 0 ? distFromCentre / maxDist : 1f;
        float roll = rng.Randf();

        if (ratio < 0.25f)
        {
            // Inner city: mostly downtown/commercial.
            if (roll < 0.4f) return DistrictType.Downtown;
            if (roll < 0.8f) return DistrictType.Commercial;
            return DistrictType.Leisure;
        }

        if (ratio > 0.7f)
        {
            // Outer: mostly residential.
            if (roll < 0.6f) return DistrictType.Residential;
            if (roll < 0.8f) return DistrictType.Industrial;
            return DistrictType.Commercial;
        }

        // Middle ring: mixed.
        if (roll < 0.3f) return DistrictType.Residential;
        if (roll < 0.6f) return DistrictType.Commercial;
        if (roll < 0.8f) return DistrictType.Industrial;
        return DistrictType.Leisure;
    }
}
```

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds.

**Step 3: Commit**

```bash
git add Simulation/DistrictGenerator.cs
git commit -m "feat: add district seed generator with Poisson disk sampling"
```

---

### Task 4: Organic Road Network Generator

The core new road generator. Replaces the grid-based system. Produces a list of road nodes and segments that the `RoadGraphBuilder` can consume.

**Files:**
- Create: `OrganicRoadGenerator.cs`

**Step 1: Implement**

This is the largest single file. It has 4 phases: district connection (arterials), terrain-following waypoints, local street branching, and mesh rendering.

In `OrganicRoadGenerator.cs`:

```csharp
using Godot;
using NeonTransit.Simulation;
using System;
using System.Collections.Generic;

namespace NeonTransit;

public static class OrganicRoadGenerator
{
    public struct RoadNode
    {
        public int Id;
        public Vector3 Position;
        public bool IsArterial;
        public bool IsDistrictCentre;
        public int DistrictId; // -1 if not associated with a specific district
    }

    public struct RoadSegment
    {
        public int FromNodeId;
        public int ToNodeId;
        public bool IsArterial;
    }

    public struct OrganicRoadNetwork
    {
        public Node3D RootNode;
        public List<RoadNode> Nodes;
        public List<RoadSegment> Segments;
    }

    private const float RoadElevation = 0.28f;
    private const float LaneWidth = 1.1f;
    private const float LaneGap = 0.25f;
    private const float RoadShoulder = 0.5f;
    private const float ArterialWaypointInterval = 30f;
    private const float LocalBranchInterval = 35f;
    private const float LocalBranchLength = 25f;
    private const float SnapDistance = 15f;

    public static OrganicRoadNetwork Generate(
        float citySize,
        List<District> districts,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel)
    {
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xACAB;

        var nodes = new List<RoadNode>();
        var segments = new List<RoadSegment>();

        // Phase 1: Create district centre nodes.
        var districtNodeIds = new int[districts.Count];
        for (int i = 0; i < districts.Count; i++)
        {
            districtNodeIds[i] = nodes.Count;
            nodes.Add(new RoadNode
            {
                Id = nodes.Count,
                Position = districts[i].Position,
                IsArterial = true,
                IsDistrictCentre = true,
                DistrictId = i,
            });
        }

        // Phase 2: Connect districts with arterials.
        var arterialEdges = BuildArterialConnections(districts, seed);
        foreach (var edge in arterialEdges)
        {
            AddArterialPolyline(
                nodes, segments,
                districtNodeIds[edge.From],
                districtNodeIds[edge.To],
                districts[edge.From], districts[edge.To],
                noise, heightScale, waterLevel, rng);
        }

        // Phase 3: Local streets branching from each district.
        for (int d = 0; d < districts.Count; d++)
        {
            var district = districts[d];
            int density = district.Type switch
            {
                DistrictType.Downtown => 6,
                DistrictType.Commercial => 5,
                DistrictType.Industrial => 3,
                DistrictType.Residential => 4,
                DistrictType.Leisure => 2,
                _ => 3,
            };

            BranchLocalStreets(
                nodes, segments, districtNodeIds[d],
                districts[d], density, citySize,
                noise, heightScale, waterLevel, rng);
        }

        // Phase 4: Snap nearby local street endpoints to create cross-district connections.
        SnapNearbyEndpoints(nodes, segments, SnapDistance);

        // Render meshes.
        var root = RenderRoadMeshes(nodes, segments, noise, heightScale);

        return new OrganicRoadNetwork
        {
            RootNode = root,
            Nodes = nodes,
            Segments = segments,
        };
    }

    private static List<GraphAlgorithms.WeightedEdge> BuildArterialConnections(
        List<District> districts, uint seed)
    {
        // Build all potential edges between districts.
        var allEdges = new List<GraphAlgorithms.WeightedEdge>();
        for (int i = 0; i < districts.Count; i++)
        {
            for (int j = i + 1; j < districts.Count; j++)
            {
                float dist = districts[i].Position.DistanceTo(districts[j].Position);
                allEdges.Add(new GraphAlgorithms.WeightedEdge(i, j, dist));
            }
        }

        // MST + 30% extra edges for loops.
        return GraphAlgorithms.MstPlusExtraEdges(
            districts.Count, allEdges, 0.30f, seed ^ 0xART0);
    }

    private static void AddArterialPolyline(
        List<RoadNode> nodes, List<RoadSegment> segments,
        int fromDistrictNodeId, int toDistrictNodeId,
        District fromDistrict, District toDistrict,
        FastNoiseLite noise, float heightScale, float waterLevel,
        RandomNumberGenerator rng)
    {
        Vector3 start = fromDistrict.Position;
        Vector3 end = toDistrict.Position;
        float totalDist = start.DistanceTo(end);

        // How many intermediate waypoints (terrain-following).
        int waypointCount = Mathf.Max(1, Mathf.FloorToInt(totalDist / ArterialWaypointInterval));

        int prevNodeId = fromDistrictNodeId;
        for (int w = 1; w <= waypointCount; w++)
        {
            float t = (float)w / (waypointCount + 1);
            Vector3 lerped = start.Lerp(end, t);

            // Add lateral jitter based on terrain to create natural curves.
            Vector3 dir = (end - start).Normalized();
            Vector3 perp = new Vector3(-dir.Z, 0, dir.X);
            float jitter = rng.RandfRange(-12f, 12f);
            lerped += perp * jitter;

            float y = TerrainGenerator.SampleHeight(noise, heightScale, lerped.X, lerped.Z);

            // Skip waypoints that would be underwater.
            if (y < waterLevel) continue;

            lerped.Y = y;

            int nodeId = nodes.Count;
            nodes.Add(new RoadNode
            {
                Id = nodeId,
                Position = lerped,
                IsArterial = true,
                IsDistrictCentre = false,
                DistrictId = -1,
            });

            segments.Add(new RoadSegment
            {
                FromNodeId = prevNodeId,
                ToNodeId = nodeId,
                IsArterial = true,
            });

            prevNodeId = nodeId;
        }

        // Final segment to the destination district.
        segments.Add(new RoadSegment
        {
            FromNodeId = prevNodeId,
            ToNodeId = toDistrictNodeId,
            IsArterial = true,
        });
    }

    private static void BranchLocalStreets(
        List<RoadNode> nodes, List<RoadSegment> segments,
        int centreNodeId, District district, int branchCount,
        float citySize, FastNoiseLite noise, float heightScale,
        float waterLevel, RandomNumberGenerator rng)
    {
        float halfSize = citySize / 2f;
        float angleStep = Mathf.Tau / branchCount;
        float baseAngle = rng.RandfRange(0, Mathf.Tau);

        for (int b = 0; b < branchCount; b++)
        {
            float angle = baseAngle + b * angleStep + rng.RandfRange(-0.3f, 0.3f);
            Vector3 dir = new Vector3(Mathf.Cos(angle), 0, Mathf.Sin(angle));

            int prevNodeId = centreNodeId;
            Vector3 pos = district.Position;

            // Grow the branch outward with 2-4 segments.
            int segCount = rng.RandiRange(2, 4);
            for (int s = 0; s < segCount; s++)
            {
                float length = LocalBranchLength + rng.RandfRange(-8f, 8f);
                Vector3 nextPos = pos + dir * length;

                // Add some curve by rotating direction slightly.
                float turn = rng.RandfRange(-0.4f, 0.4f);
                dir = new Vector3(
                    dir.X * Mathf.Cos(turn) - dir.Z * Mathf.Sin(turn),
                    0,
                    dir.X * Mathf.Sin(turn) + dir.Z * Mathf.Cos(turn));

                // Bounds check.
                if (Mathf.Abs(nextPos.X) > halfSize * 0.95f ||
                    Mathf.Abs(nextPos.Z) > halfSize * 0.95f)
                    break;

                float y = TerrainGenerator.SampleHeight(noise, heightScale, nextPos.X, nextPos.Z);
                if (y < waterLevel) break;

                nextPos.Y = y;

                int nodeId = nodes.Count;
                nodes.Add(new RoadNode
                {
                    Id = nodeId,
                    Position = nextPos,
                    IsArterial = false,
                    IsDistrictCentre = false,
                    DistrictId = district.Id,
                });

                segments.Add(new RoadSegment
                {
                    FromNodeId = prevNodeId,
                    ToNodeId = nodeId,
                    IsArterial = false,
                });

                prevNodeId = nodeId;
                pos = nextPos;
            }
        }
    }

    private static void SnapNearbyEndpoints(
        List<RoadNode> nodes, List<RoadSegment> segments, float snapDist)
    {
        // Find leaf nodes (only appear once in segments).
        var connectionCount = new Dictionary<int, int>();
        foreach (var seg in segments)
        {
            connectionCount[seg.FromNodeId] = connectionCount.GetValueOrDefault(seg.FromNodeId) + 1;
            connectionCount[seg.ToNodeId] = connectionCount.GetValueOrDefault(seg.ToNodeId) + 1;
        }

        var leaves = new List<int>();
        foreach (var (nodeId, count) in connectionCount)
        {
            if (count == 1 && !nodes[nodeId].IsDistrictCentre)
                leaves.Add(nodeId);
        }

        // Try to snap each leaf to the nearest non-adjacent node.
        var snapped = new HashSet<int>();
        float snapDistSq = snapDist * snapDist;

        foreach (int leafId in leaves)
        {
            if (snapped.Contains(leafId)) continue;

            Vector3 leafPos = nodes[leafId].Position;
            int bestTarget = -1;
            float bestDistSq = snapDistSq;

            for (int i = 0; i < nodes.Count; i++)
            {
                if (i == leafId) continue;
                if (snapped.Contains(i)) continue;

                float dSq = leafPos.DistanceSquaredTo(nodes[i].Position);
                if (dSq < bestDistSq)
                {
                    // Check it's not already connected.
                    bool alreadyConnected = false;
                    foreach (var seg in segments)
                    {
                        if ((seg.FromNodeId == leafId && seg.ToNodeId == i) ||
                            (seg.FromNodeId == i && seg.ToNodeId == leafId))
                        {
                            alreadyConnected = true;
                            break;
                        }
                    }
                    if (alreadyConnected) continue;

                    bestDistSq = dSq;
                    bestTarget = i;
                }
            }

            if (bestTarget >= 0)
            {
                segments.Add(new RoadSegment
                {
                    FromNodeId = leafId,
                    ToNodeId = bestTarget,
                    IsArterial = false,
                });
                snapped.Add(leafId);
            }
        }
    }

    private static Node3D RenderRoadMeshes(
        List<RoadNode> nodes, List<RoadSegment> segments,
        FastNoiseLite noise, float heightScale)
    {
        var root = new Node3D { Name = "Roads" };
        var surfaceMat = NeonMaterials.RoadSurface();
        var lineMat = NeonMaterials.RoadLaneLine();

        float totalWidth = LaneWidth * 2f + LaneGap + RoadShoulder * 2f;

        foreach (var seg in segments)
        {
            Vector3 start = nodes[seg.FromNodeId].Position;
            Vector3 end = nodes[seg.ToNodeId].Position;

            var dir = (end - start);
            dir.Y = 0;
            if (dir.LengthSquared() < 0.01f) continue;
            dir = dir.Normalized();
            var perp = new Vector3(-dir.Z, 0, dir.X);

            float h0 = start.Y + RoadElevation;
            float h1 = end.Y + RoadElevation;

            float width = seg.IsArterial ? totalWidth : totalWidth * 0.75f;

            // Road bed.
            AddLaneQuad(root, start, end, dir, perp, 0f, width, h0, h1, surfaceMat);

            // Lane lines.
            float laneOffset = LaneWidth / 2f + LaneGap / 2f;
            float lineWidth = LaneWidth * 0.22f;
            AddLaneQuad(root, start, end, dir, perp, -laneOffset, lineWidth, h0 + 0.03f, h1 + 0.03f, lineMat);
            AddLaneQuad(root, start, end, dir, perp, laneOffset, lineWidth, h0 + 0.03f, h1 + 0.03f, lineMat);

            // Centre line.
            AddLaneQuad(root, start, end, dir, perp, 0, Mathf.Max(0.08f, LaneGap * 0.5f), h0 + 0.04f, h1 + 0.04f, lineMat);
        }

        return root;
    }

    private static void AddLaneQuad(
        Node3D parent, Vector3 start, Vector3 end,
        Vector3 dir, Vector3 perp,
        float lateralOffset, float width, float h0, float h1,
        StandardMaterial3D mat)
    {
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        Vector3 centre0 = new Vector3(start.X, h0, start.Z) + perp * lateralOffset;
        Vector3 centre1 = new Vector3(end.X, h1, end.Z) + perp * lateralOffset;
        Vector3 side = perp * (width / 2f);

        var a = centre0 - side;
        var b = centre0 + side;
        var c = centre1 + side;
        var d = centre1 - side;

        var normal = Vector3.Up;
        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(c);
        st.SetNormal(normal);
        st.AddVertex(b);

        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(d);
        st.SetNormal(normal);
        st.AddVertex(c);

        st.SetMaterial(mat);
        var mesh = st.Commit();
        parent.AddChild(new MeshInstance3D
        {
            Mesh = mesh,
            MaterialOverride = mat,
        });
    }
}
```

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds.

**Step 3: Commit**

```bash
git add OrganicRoadGenerator.cs
git commit -m "feat: add organic road network generator with arterials and local streets"
```

---

### Task 5: Water Plane

A simple flat mesh at the water level with a glowing material.

**Files:**
- Create: `WaterGenerator.cs`

**Step 1: Implement**

In `WaterGenerator.cs`:

```csharp
using Godot;

namespace NeonTransit;

public static class WaterGenerator
{
    public static MeshInstance3D Generate(float terrainSize, float waterLevel)
    {
        var planeMesh = new PlaneMesh
        {
            Size = new Vector2(terrainSize, terrainSize),
        };

        var mat = new StandardMaterial3D
        {
            AlbedoColor = new Color(0.02f, 0.06f, 0.14f, 0.7f),
            Emission = new Color(0.03f, 0.10f, 0.22f),
            EmissionEnabled = true,
            EmissionEnergyMultiplier = 0.8f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            CullMode = BaseMaterial3D.CullModeEnum.Disabled,
            Roughness = 0.15f,
            Metallic = 0.3f,
        };

        return new MeshInstance3D
        {
            Name = "Water",
            Mesh = planeMesh,
            MaterialOverride = mat,
            Position = new Vector3(0, waterLevel, 0),
        };
    }
}
```

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds.

**Step 3: Commit**

```bash
git add WaterGenerator.cs
git commit -m "feat: add water plane generator"
```

---

### Task 6: Tree Generator

Poisson disk scattered trees rendered as `MultiMeshInstance3D`.

**Files:**
- Create: `TreeGenerator.cs`

**Step 1: Implement**

In `TreeGenerator.cs`:

```csharp
using Godot;
using NeonTransit.Simulation;
using System;
using System.Collections.Generic;

namespace NeonTransit;

public static class TreeGenerator
{
    private const float TreeMinDistance = 4f;
    private const float MinRoadClearance = 5f;
    private const float MinBuildingClearance = 3f;

    public static Node3D Generate(
        float citySize,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        List<OrganicRoadGenerator.RoadNode> roadNodes,
        List<OrganicRoadGenerator.RoadSegment> roadSegments,
        BuildingRegistry buildings)
    {
        float halfSize = citySize / 2f;

        // Collect road segment world positions for clearance checking.
        var roadPositions = new List<Vector3>();
        foreach (var node in roadNodes)
            roadPositions.Add(node.Position);

        var buildingPositions = new List<Vector3>();
        foreach (var b in buildings.All)
            buildingPositions.Add(b.Position);

        var candidates = PoissonDiskSampler.Sample(
            width: citySize,
            height: citySize,
            minDistance: TreeMinDistance,
            seed: seed ^ 0x7733,
            reject: p =>
            {
                float wx = p.X - halfSize;
                float wz = p.Y - halfSize;
                float h = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz);
                if (h < waterLevel) return true;

                // Reject if too close to any road node.
                foreach (var rp in roadPositions)
                {
                    float dx = wx - rp.X;
                    float dz = wz - rp.Z;
                    if (dx * dx + dz * dz < MinRoadClearance * MinRoadClearance)
                        return true;
                }

                // Reject if too close to any building.
                foreach (var bp in buildingPositions)
                {
                    float dx = wx - bp.X;
                    float dz = wz - bp.Z;
                    if (dx * dx + dz * dz < MinBuildingClearance * MinBuildingClearance)
                        return true;
                }

                return false;
            });

        if (candidates.Count == 0)
            return new Node3D { Name = "Trees" };

        // Create simple cone mesh for tree.
        var treeMesh = CreateTreeMesh();
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0x7734;

        var multiMesh = new MultiMesh
        {
            TransformFormat = MultiMesh.TransformFormatEnum.Transform3D,
            Mesh = treeMesh,
            InstanceCount = candidates.Count,
        };

        for (int i = 0; i < candidates.Count; i++)
        {
            float wx = candidates[i].X - halfSize;
            float wz = candidates[i].Y - halfSize;
            float y = TerrainGenerator.SampleHeight(noise, heightScale, wx, wz);

            float scale = rng.RandfRange(0.6f, 1.4f);
            float rotation = rng.RandfRange(0, Mathf.Tau);

            var xform = Transform3D.Identity;
            xform = xform.Scaled(new Vector3(scale, scale * rng.RandfRange(0.8f, 1.5f), scale));
            xform = xform.Rotated(Vector3.Up, rotation);
            xform.Origin = new Vector3(wx, y, wz);

            multiMesh.SetInstanceTransform(i, xform);
        }

        var instance = new MultiMeshInstance3D
        {
            Name = "Trees",
            Multimesh = multiMesh,
            MaterialOverride = TreeMaterial(),
        };

        return instance;
    }

    private static ArrayMesh CreateTreeMesh()
    {
        // Simple cone: 8-sided pyramid + base.
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        float radius = 0.8f;
        float height = 2.5f;
        int sides = 8;
        var apex = new Vector3(0, height, 0);

        for (int i = 0; i < sides; i++)
        {
            float a0 = Mathf.Tau * i / sides;
            float a1 = Mathf.Tau * (i + 1) / sides;
            var p0 = new Vector3(Mathf.Cos(a0) * radius, 0, Mathf.Sin(a0) * radius);
            var p1 = new Vector3(Mathf.Cos(a1) * radius, 0, Mathf.Sin(a1) * radius);

            // Side face.
            var normal = (p0 + p1).Normalized();
            normal.Y = radius / height;
            normal = normal.Normalized();

            st.SetNormal(normal);
            st.AddVertex(p0);
            st.SetNormal(normal);
            st.AddVertex(apex);
            st.SetNormal(normal);
            st.AddVertex(p1);
        }

        return st.Commit();
    }

    private static StandardMaterial3D TreeMaterial()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = NeonMaterials.TerrainFill * 1.2f,
            Emission = NeonMaterials.TerrainGlow * 0.4f,
            EmissionEnabled = true,
            EmissionEnergyMultiplier = 0.5f,
            Roughness = 0.9f,
            CullMode = BaseMaterial3D.CullModeEnum.Disabled,
        };
    }
}
```

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds.

**Step 3: Commit**

```bash
git add TreeGenerator.cs
git commit -m "feat: add tree generator with Poisson disk placement and MultiMesh instancing"
```

---

### Task 7: Adapt RoadGraphBuilder for Organic Roads

Rewrite to consume `OrganicRoadGenerator.OrganicRoadNetwork` instead of the grid-based `RoadNetwork`.

**Files:**
- Modify: `Simulation/RoadGraphBuilder.cs`

**Step 1: Rewrite RoadGraphBuilder**

Replace the entire body of `RoadGraphBuilder.cs` with:

```csharp
using Godot;

namespace NeonTransit.Simulation;

public static class RoadGraphBuilder
{
    private const uint GraphSeedSalt = 0x47525048;

    public static RoadGraph Build(
        OrganicRoadGenerator.OrganicRoadNetwork network,
        uint seed)
    {
        var graph = new RoadGraph();
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ GraphSeedSalt;

        const float arterialSpeed = 14.0f;
        const float sideStreetSpeed = 8.0f;

        // Create graph nodes from road network nodes.
        foreach (var roadNode in network.Nodes)
        {
            float lightChance = roadNode.IsArterial ? 0.5f : 0.12f;
            bool hasLight = rng.Randf() < lightChance;

            graph.AddNode(new RoadGraph.Node
            {
                Id = roadNode.Id,
                Position = roadNode.Position,
                HasTrafficLight = hasLight,
                IsArterial = roadNode.IsArterial,
            });
        }

        int nextEdgeId = 0;

        // Create bidirectional edges from road segments.
        foreach (var seg in network.Segments)
        {
            var fromPos = network.Nodes[seg.FromNodeId].Position;
            var toPos = network.Nodes[seg.ToNodeId].Position;
            float length = fromPos.DistanceTo(toPos);
            if (length < 0.01f) continue;

            var direction = (toPos - fromPos).Normalized();
            var perpendicular = new Vector3(-direction.Z, 0, direction.X);
            int lanes = seg.IsArterial ? 2 : 1;
            float speed = seg.IsArterial ? arterialSpeed : sideStreetSpeed;

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = seg.FromNodeId,
                ToNodeId = seg.ToNodeId,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = fromPos,
                End = toPos,
                Direction = direction,
                Perpendicular = perpendicular,
            });

            graph.AddEdge(new RoadGraph.Edge
            {
                Id = nextEdgeId++,
                FromNodeId = seg.ToNodeId,
                ToNodeId = seg.FromNodeId,
                LanesForward = lanes,
                Length = length,
                SpeedLimit = speed,
                Start = toPos,
                End = fromPos,
                Direction = -direction,
                Perpendicular = -perpendicular,
            });
        }

        return graph;
    }
}
```

**Step 2: Build** (will fail until CityGenerator is updated — that's expected)

Keep the old method signature alongside during development if needed. The old signature gets removed in Task 10.

**Step 3: Commit**

```bash
git add Simulation/RoadGraphBuilder.cs
git commit -m "refactor: adapt RoadGraphBuilder for organic road network"
```

---

### Task 8: Adapt BuildingGenerator for Road Proximity Scatter

Replace grid-block iteration with proximity scatter along road segments.

**Files:**
- Modify: `BuildingGenerator.cs`

**Step 1: Rewrite Generate method**

Replace the `Generate` method signature and body. The new method takes `OrganicRoadNetwork` instead of `RoadNetwork`. Keep helper methods like `CreateBuilding`, `ChooseBuildingType`, `CapacityFor`.

Key changes:
- Remove grid iteration. Instead, iterate over road segments and scatter buildings along both sides.
- Use district type for building type/density instead of distance-from-centre.
- Check water level, terrain slope, and minimum distance to other buildings.

The new `Generate` signature:

```csharp
public static Node3D Generate(
    OrganicRoadGenerator.OrganicRoadNetwork roads,
    List<District> districts,
    float citySize,
    uint seed,
    FastNoiseLite noise,
    float heightScale,
    float waterLevel,
    RoadGraph graph,
    BuildingRegistry registry)
```

The new iteration:

```csharp
// For each road segment, scatter buildings along both sides.
foreach (var seg in roads.Segments)
{
    Vector3 start = roads.Nodes[seg.FromNodeId].Position;
    Vector3 end = roads.Nodes[seg.ToNodeId].Position;
    Vector3 dir = (end - start); dir.Y = 0;
    float segLen = dir.Length();
    if (segLen < 1f) continue;
    dir /= segLen;
    Vector3 perp = new Vector3(-dir.Z, 0, dir.X);

    // Find nearest district for type/density.
    int nearestDistrict = FindNearestDistrict(start.Lerp(end, 0.5f), districts);
    var districtType = nearestDistrict >= 0 ? districts[nearestDistrict].Type : DistrictType.Residential;

    float density = DensityForDistrict(districtType);
    float spacing = 6f / density; // tighter spacing for denser districts

    int count = Mathf.FloorToInt(segLen / spacing);
    for (int side = -1; side <= 1; side += 2)
    {
        for (int i = 0; i < count; i++)
        {
            float t = (i + 0.5f) / count;
            Vector3 roadPos = start.Lerp(end, t);
            float setback = RoadSetback + rng.RandfRange(0, 2f);
            Vector3 pos = roadPos + perp * side * setback;
            // ... height sample, water check, slope check, collision check, place building
        }
    }
}
```

Full implementation is lengthy but follows this pattern. See the `OrganicRoadGenerator` task for the complete file shape.

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds (with CityGenerator temporarily broken until Task 10).

**Step 3: Commit**

```bash
git add BuildingGenerator.cs
git commit -m "refactor: adapt BuildingGenerator for organic road proximity scatter"
```

---

### Task 9: Wire CityGenerator to New Pipeline

Update `CityGenerator.cs` to use the new organic road generator, district generator, water, and trees.

**Files:**
- Modify: `CityGenerator.cs`

**Step 1: Update exports and generation pipeline**

Replace `GridLines` export with new configurable parameters:

```csharp
[Export] public float CitySize = 400.0f;
[Export] public float TerrainHeightScale = 8.0f;
[Export] public int TerrainSubdivisions = 160;
[Export] public float WaterLevel = -2.0f;
[Export] public float MinDistrictSpacing = 60.0f;
```

Update `Generate` method:

```csharp
public void Generate(uint seed)
{
    foreach (var child in GetChildren()) child.QueueFree();

    FastNoiseLite noise = TerrainGenerator.CreateNoise(seed);
    float terrainSize = CitySize * TerrainFootprintScale;

    // Terrain
    var terrain = TerrainGenerator.Generate(terrainSize, TerrainSubdivisions, TerrainHeightScale, seed);
    AddChild(terrain);

    // Water
    var water = WaterGenerator.Generate(terrainSize, WaterLevel);
    AddChild(water);

    // Districts
    var districts = DistrictGenerator.Generate(
        CitySize, MinDistrictSpacing, seed, noise, TerrainHeightScale, WaterLevel);

    // Roads
    var roads = OrganicRoadGenerator.Generate(
        CitySize, districts, seed, noise, TerrainHeightScale, WaterLevel);
    AddChild(roads.RootNode);

    // Road graph
    var graph = RoadGraphBuilder.Build(roads, seed);
    var buildingRegistry = new BuildingRegistry();

    // Buildings
    var buildings = BuildingGenerator.Generate(
        roads, districts, CitySize, seed, noise, TerrainHeightScale, WaterLevel,
        graph, buildingRegistry);
    AddChild(buildings);

    // Pedestrian graph
    var pedestrianGraph = PedestrianGraphBuilder.Build(graph, buildingRegistry);
    AddChild(PedestrianPathGenerator.Render(pedestrianGraph));

    // Trees
    var trees = TreeGenerator.Generate(
        CitySize, seed, noise, TerrainHeightScale, WaterLevel,
        roads.Nodes, roads.Segments, buildingRegistry);
    AddChild(trees);

    Graph = graph;
    PedestrianGraph = pedestrianGraph;
    BuildingRegistry = buildingRegistry;

    if (DebugOptions.Enabled) LogDebugSummary(terrain, roads.RootNode, buildings);
    GD.Print($"City generated with seed {seed}: terrain + water + roads + buildings + trees.");
}
```

**Step 2: Remove old RoadGenerator dependency**

The old `RoadGenerator.cs` can be kept for reference or deleted. The old `RoadGenerator.RoadNetwork` type is no longer used. Delete `RoadGenerator.cs` or leave it as dead code for now (delete in a cleanup pass).

**Step 3: Build and fix**

Run: `dotnet build NeonTransit.sln`
Expected: Fix any remaining compilation errors (old type references, method signatures).

**Step 4: Commit**

```bash
git add CityGenerator.cs
git commit -m "refactor: wire CityGenerator to organic road pipeline with water and trees"
```

---

### Task 10: Camera Adjustment

Update camera defaults for the larger city.

**Files:**
- Modify: `CameraRig.cs`
- Modify: `scenes/Main.tscn` (if camera distance is set in scene)

**Step 1: Read CameraRig.cs and identify scale-dependent values**

Look for orbit distance, pan speed, zoom range, initial position. Scale up by roughly 3-4x to match the city size increase (120 → 400).

**Step 2: Update values**

Typical changes:
- Default orbit distance / zoom: increase ~3x
- Pan speed: increase proportionally
- Zoom min/max range: widen

**Step 3: Build and commit**

```bash
git add CameraRig.cs scenes/Main.tscn
git commit -m "adjust: scale camera defaults for larger city"
```

---

### Task 11: Delete Old RoadGenerator

Clean up the old grid-based road generator.

**Files:**
- Delete: `RoadGenerator.cs`

**Step 1: Delete and fix references**

Remove `RoadGenerator.cs`. Search the codebase for any remaining references to `RoadGenerator.RoadNetwork` and remove or update them.

**Step 2: Build**

Run: `dotnet build NeonTransit.sln`
Expected: Build succeeds with no references to old types.

**Step 3: Commit**

```bash
git rm RoadGenerator.cs
git commit -m "cleanup: remove old grid-based RoadGenerator"
```

---

### Task 12: Integration Test — Build + Run + Capture

Verify the whole pipeline works end-to-end.

**Files:** None (verification only)

**Step 1: Build**

```bash
dotnet restore NeonTransit.sln
dotnet build NeonTransit.sln
```

**Step 2: Run unit tests**

```bash
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

Expected: All Poisson + MST tests pass.

**Step 3: Run debug scene**

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --debug-scene \
  --debug-autoquit 3
```

Expected: Godot opens, generates the city, shows organic roads + terrain + water + trees, exits cleanly.

**Step 4: Visual capture**

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-repro.lua \
  --debug-autoquit 5
```

Inspect the captured screenshots for:
1. Road network looks organic (not grid).
2. Roads follow terrain elevation.
3. Buildings cluster along roads.
4. Water fills low areas.
5. Trees fill open spaces.
6. Simulation runs (cars move, pedestrians walk).

**Step 5: Final commit**

```bash
git add -A
git commit -m "verified: organic city generator working end-to-end"
```

---

### Task 13: Constrain Arterial Topology To Nearby Districts

The current generator still picks arterial loops from an all-pairs district graph. That's where the long diagonal cuts come from. Fix that first, before touching smoothing or local branching.

**Files:**
- Create: `Simulation/OrganicRoadTopology.cs`
- Create: `Tests/OrganicRoadTopologyTests.cs`
- Modify: `OrganicRoadGenerator.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`

**Step 1: Write failing tests for the pure topology helper**

In `Tests/OrganicRoadTopologyTests.cs`, add focused tests around candidate selection and perimeter links:

```csharp
using System.Linq;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class OrganicRoadTopologyTests
{
    [Fact]
    public void CandidateEdges_OnlyUseNearbyNeighbours()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, 0f, 0f),
            new OrganicRoadTopology.DistrictPoint(1, 12f, 0f),
            new OrganicRoadTopology.DistrictPoint(2, 24f, 0f),
            new OrganicRoadTopology.DistrictPoint(3, 0f, 12f),
            new OrganicRoadTopology.DistrictPoint(4, 120f, 120f),
        };

        var edges = OrganicRoadTopology.BuildCandidateEdges(
            districts,
            maxNeighboursPerDistrict: 2,
            maxEdgeLength: 40f);

        Assert.DoesNotContain(edges, e =>
            (e.From == 0 && e.To == 4) || (e.From == 4 && e.To == 0));
    }

    [Fact]
    public void PerimeterRing_ConnectsOuterDistrictsInAngleOrder()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, 0f, 20f),
            new OrganicRoadTopology.DistrictPoint(1, 20f, 0f),
            new OrganicRoadTopology.DistrictPoint(2, 0f, -20f),
            new OrganicRoadTopology.DistrictPoint(3, -20f, 0f),
            new OrganicRoadTopology.DistrictPoint(4, 0f, 0f),
        };

        var ring = OrganicRoadTopology.BuildPerimeterRingEdges(districts, 4);

        Assert.Equal(4, ring.Count);
        Assert.All(ring, edge => Assert.NotEqual(4, edge.From));
        Assert.All(ring, edge => Assert.NotEqual(4, edge.To));
    }

    [Fact]
    public void ArterialEdgeSet_DoesNotInventAllPairsShortcuts()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, -30f, 0f),
            new OrganicRoadTopology.DistrictPoint(1, -10f, 18f),
            new OrganicRoadTopology.DistrictPoint(2, 12f, 16f),
            new OrganicRoadTopology.DistrictPoint(3, 30f, -2f),
            new OrganicRoadTopology.DistrictPoint(4, 10f, -22f),
            new OrganicRoadTopology.DistrictPoint(5, -16f, -20f),
        };

        var chosen = OrganicRoadTopology.BuildArterialEdgeSet(
            districts,
            seed: 42,
            maxNeighboursPerDistrict: 3,
            extraEdgeRatio: 0.2f);

        var candidates = OrganicRoadTopology.BuildCandidateEdges(districts, 3, 90f)
            .Concat(OrganicRoadTopology.BuildPerimeterRingEdges(districts, 5))
            .Select(e => (Math.Min(e.From, e.To), Math.Max(e.From, e.To)))
            .ToHashSet();

        Assert.All(chosen, edge =>
            Assert.Contains((Math.Min(edge.From, edge.To), Math.Max(edge.From, edge.To)), candidates));
    }
}
```

Add the pure helper to `Tests/NeonTransit.Tests.csproj`:

```xml
<Compile Include="..\Simulation\OrganicRoadTopology.cs" Link="OrganicRoadTopology.cs" />
```

**Step 2: Run the targeted tests**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~OrganicRoadTopology" -v m
```

Expected: fail because `OrganicRoadTopology` doesn't exist yet.

**Step 3: Implement `Simulation/OrganicRoadTopology.cs`**

Keep this file Godot-free so the test project can link it directly. It only needs enough logic to choose good arterial candidates.

```csharp
namespace NeonTransit.Simulation;

public static class OrganicRoadTopology
{
    public readonly record struct DistrictPoint(int Id, float X, float Z);

    public static List<GraphAlgorithms.WeightedEdge> BuildCandidateEdges(
        IReadOnlyList<DistrictPoint> districts,
        int maxNeighboursPerDistrict,
        float maxEdgeLength)

    public static List<GraphAlgorithms.WeightedEdge> BuildPerimeterRingEdges(
        IReadOnlyList<DistrictPoint> districts,
        int ringDistrictCount)

    public static List<GraphAlgorithms.WeightedEdge> BuildArterialEdgeSet(
        IReadOnlyList<DistrictPoint> districts,
        uint seed,
        int maxNeighboursPerDistrict,
        float extraEdgeRatio)
}
```

Implementation notes:
- `BuildCandidateEdges(...)` should create a symmetric k-nearest-neighbour graph. A district can nominate its 3 closest dry neighbours, but the final edge list should be de-duplicated and undirected.
- `BuildPerimeterRingEdges(...)` should pick the outer districts by radius from the city centre, sort them by polar angle, and connect adjacent items in that order.
- `BuildArterialEdgeSet(...)` should run `GraphAlgorithms.MstPlusExtraEdges(...)` only on the constrained candidate set plus the perimeter ring edges. If the candidate graph is disconnected, increase neighbour count and rebuild until the MST succeeds.

**Step 4: Integrate the helper into `OrganicRoadGenerator.cs`**

Replace the current all-pairs `BuildArterialConnections(...)` implementation with a mapper that converts `District` to `OrganicRoadTopology.DistrictPoint`, calls `BuildArterialEdgeSet(...)`, and returns the chosen edges.

Keep the signature the same:

```csharp
private static List<GraphAlgorithms.WeightedEdge> BuildArterialConnections(
    List<District> districts,
    uint seed)
```

The body changes. It should no longer build every possible district pair.

**Step 5: Run build and tests**

```bash
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

Expected: build succeeds, new topology tests pass.

**Step 6: Visual verify**

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-repro.lua \
  --debug-autoquit 5
```

Verify: the map still has loops, but the obvious district-to-district diagonal slash lines are gone.

**Step 7: Commit**

```bash
git add Simulation/OrganicRoadTopology.cs Tests/OrganicRoadTopologyTests.cs Tests/NeonTransit.Tests.csproj OrganicRoadGenerator.cs
git commit -m "fix: constrain arterial topology to nearby districts"
```

---

### Task 14: Resolve Geometric Crossings Into Real Junctions

Rejecting crossings isn't enough. Real roads need real junctions. Add a planarisation pass that splits crossing segments into proper nodes.

**Files:**
- Modify: `Simulation/OrganicRoadTopology.cs`
- Modify: `Tests/OrganicRoadTopologyTests.cs`
- Modify: `OrganicRoadGenerator.cs`

**Step 1: Add failing planarisation tests**

Extend `Tests/OrganicRoadTopologyTests.cs` with three cases:

```csharp
[Fact]
public void Planarize_SplitsSimpleXCrossing()
{
    var nodes = new[]
    {
        new OrganicRoadTopology.TopologyNode(0, -10f, 0f),
        new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
        new OrganicRoadTopology.TopologyNode(2, 0f, -10f),
        new OrganicRoadTopology.TopologyNode(3, 0f, 10f),
    };

    var segments = new[]
    {
        new OrganicRoadTopology.TopologySegment(0, 1, true),
        new OrganicRoadTopology.TopologySegment(2, 3, true),
    };

    var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 0.5f);

    Assert.Equal(5, result.Nodes.Count);
    Assert.Equal(4, result.Segments.Count);
}

[Fact]
public void Planarize_MergesEndpointOntoNearbySegment()
{
    var nodes = new[]
    {
        new OrganicRoadTopology.TopologyNode(0, -10f, 0f),
        new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
        new OrganicRoadTopology.TopologyNode(2, 0f, -10f),
        new OrganicRoadTopology.TopologyNode(3, 0.2f, -0.4f),
    };

    var segments = new[]
    {
        new OrganicRoadTopology.TopologySegment(0, 1, true),
        new OrganicRoadTopology.TopologySegment(2, 3, false),
    };

    var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 1.0f);

    Assert.Equal(5, result.Nodes.Count);
    Assert.Equal(4, result.Segments.Count);
}

[Fact]
public void Planarize_ResultHasNoRemainingCrossings()
{
    var nodes = new[]
    {
        new OrganicRoadTopology.TopologyNode(0, -12f, 0f),
        new OrganicRoadTopology.TopologyNode(1, 12f, 0f),
        new OrganicRoadTopology.TopologyNode(2, 0f, -12f),
        new OrganicRoadTopology.TopologyNode(3, 0f, 12f),
        new OrganicRoadTopology.TopologyNode(4, -8f, -8f),
        new OrganicRoadTopology.TopologyNode(5, 8f, 8f),
    };

    var segments = new[]
    {
        new OrganicRoadTopology.TopologySegment(0, 1, true),
        new OrganicRoadTopology.TopologySegment(2, 3, true),
        new OrganicRoadTopology.TopologySegment(4, 5, false),
    };

    var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 0.5f);
    Assert.False(OrganicRoadTopology.HasCrossingSegments(result.Nodes, result.Segments));
}
```

**Step 2: Implement planarisation helpers in `Simulation/OrganicRoadTopology.cs`**

Add these testable types and methods:

```csharp
public readonly record struct TopologyNode(int Id, float X, float Z);
public readonly record struct TopologySegment(int FromId, int ToId, bool IsArterial);

public readonly record struct PlanarizedNetwork(
    List<TopologyNode> Nodes,
    List<TopologySegment> Segments);

public static PlanarizedNetwork Planarize(
    IReadOnlyList<TopologyNode> nodes,
    IReadOnlyList<TopologySegment> segments,
    float snapTolerance);

public static bool HasCrossingSegments(
    IReadOnlyList<TopologyNode> nodes,
    IReadOnlyList<TopologySegment> segments);
```

Implementation notes:
- Detect proper XZ crossings between segment pairs that do not share endpoints.
- Insert a junction node at each crossing, split both segments, and preserve the original `IsArterial` flag on the replacement pieces.
- Snap a segment endpoint onto another segment when it's within tolerance of that segment, then split the target segment into a T-junction.
- Deduplicate nearly identical nodes and prune zero-length or tiny duplicate segments before returning.

**Step 3: Integrate planarisation into `OrganicRoadGenerator.Generate(...)`**

Call the new helper after local roads have been generated and after `SnapNearbyEndpoints(...)`, because snapped shortcuts can create fresh crossings:

```csharp
SnapNearbyEndpoints(nodes, segments, SnapDistance);
PlanarizeRoadNetwork(nodes, segments, noise, heightScale);
```

Implement a private `PlanarizeRoadNetwork(...)` adapter in `OrganicRoadGenerator.cs` that:
- converts `RoadNode` and `RoadSegment` into the pure `TopologyNode` and `TopologySegment` types,
- runs `OrganicRoadTopology.Planarize(...)`,
- rebuilds the `nodes` and `segments` lists,
- re-samples `Y` from `TerrainGenerator.SampleHeight(...)` for any inserted nodes.

**Step 4: Run build and tests**

```bash
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~OrganicRoadTopology" -v m
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

Expected: the new planarisation tests pass, full suite stays green.

**Step 5: Visual verify**

Run the usual bounded debug scene.

Verify:
- no visible X-crossings remain
- T-junctions are real graph nodes, not lines drawn through each other
- the city is still connected end-to-end

**Step 6: Commit**

```bash
git add Simulation/OrganicRoadTopology.cs Tests/OrganicRoadTopologyTests.cs OrganicRoadGenerator.cs
git commit -m "fix: resolve road crossings into junctions"
```

---

### Task 15: Rewrite Local Branching Around Parent-Road Headings

The current branch code can still produce little starbursts because the angles are picked from a free random base angle. Replace that with heading-aware branch planning.

**Files:**
- Create: `Simulation/BranchDirectionPlanner.cs`
- Create: `Tests/BranchDirectionPlannerTests.cs`
- Modify: `OrganicRoadGenerator.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`

**Step 1: Write failing tests for branch direction selection**

In `Tests/BranchDirectionPlannerTests.cs`:

```csharp
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class BranchDirectionPlannerTests
{
    [Fact]
    public void PrimaryBranchAngles_StayNearPerpendicularToParent()
    {
        var angles = BranchDirectionPlanner.BuildPrimaryAngles(
            parentAngleRadians: 0f,
            branchPairs: 2,
            seed: 42);

        Assert.All(angles, angle =>
        {
            float delta = BranchDirectionPlanner.SmallestAngleDelta(angle, MathF.PI * 0.5f);
            float other = BranchDirectionPlanner.SmallestAngleDelta(angle, -MathF.PI * 0.5f);
            Assert.True(MathF.Min(MathF.Abs(delta), MathF.Abs(other)) < 0.75f);
        });
    }

    [Fact]
    public void PrimaryBranchAngles_ArriveAsLeftRightPairs()
    {
        var angles = BranchDirectionPlanner.BuildPrimaryAngles(0f, 1, seed: 99);
        Assert.Equal(2, angles.Count);
        Assert.True(angles[0] * angles[1] < 0f);
    }

    [Fact]
    public void SubBranchAngle_StaysCloseToIncomingDirection()
    {
        float angle = BranchDirectionPlanner.BuildSubBranchAngle(
            incomingAngleRadians: 1.0f,
            seed: 123);

        float delta = MathF.Abs(BranchDirectionPlanner.SmallestAngleDelta(angle, 1.0f));
        Assert.InRange(delta, 0f, 0.8f);
    }
}
```

Link the helper in `Tests/NeonTransit.Tests.csproj`:

```xml
<Compile Include="..\Simulation\BranchDirectionPlanner.cs" Link="BranchDirectionPlanner.cs" />
```

**Step 2: Run the targeted tests**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~BranchDirectionPlanner" -v m
```

Expected: fail because the helper doesn't exist yet.

**Step 3: Implement `Simulation/BranchDirectionPlanner.cs`**

Keep it pure. It only needs angle math and deterministic random numbers.

```csharp
namespace NeonTransit.Simulation;

public static class BranchDirectionPlanner
{
    public static List<float> BuildPrimaryAngles(
        float parentAngleRadians,
        int branchPairs,
        int seed);

    public static float BuildSubBranchAngle(
        float incomingAngleRadians,
        int seed);

    public static float SmallestAngleDelta(float a, float b);
}
```

Implementation notes:
- `BuildPrimaryAngles(...)` should emit left/right angles around the parent tangent, roughly `parent ± PI/2`, with a little jitter.
- `BuildSubBranchAngle(...)` should stay closer to the incoming local-road direction, with a tighter turn range than the primary branch case.
- The helper should be deterministic from the provided seed.

**Step 4: Integrate the planner into `OrganicRoadGenerator.cs`**

Rewrite local branching so the generator:
- iterates arterial nodes and derives a parent tangent from connected arterial segments,
- calls `BuildPrimaryAngles(...)` instead of `baseAngle + angleStep`,
- uses the incoming segment direction for one level of local sub-branches,
- rejects branch candidates that duplicate an existing corridor or create a very acute junction (for example, under 35 degrees).

This will change the `BranchLocalStreets(...)` signature. It should now take the origin position, the district id, and the reference heading for the branch.

**Step 5: Run build and tests**

```bash
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

**Step 6: Visual verify**

Run the bounded debug scene.

Verify:
- local streets peel off left and right from arterial corridors
- there are no obvious radial starbursts around a single anchor
- sub-branches look like neighbourhood streets, not fireworks

**Step 7: Commit**

```bash
git add Simulation/BranchDirectionPlanner.cs Tests/BranchDirectionPlannerTests.cs Tests/NeonTransit.Tests.csproj OrganicRoadGenerator.cs
git commit -m "fix: branch local streets from parent road headings"
```

---

### Task 16: Quiet Local-Road Rendering

Even with better topology, the scene still reads too busy if every local street gets the same bright lane treatment as an arterial. Tone that down.

**Files:**
- Modify: `OrganicRoadGenerator.cs`
- Modify: `NeonMaterials.cs` (only if you need a distinct local-road surface colour)

**Step 1: Split local-road and arterial rendering paths**

Update `RenderRoadMeshes(...)` so it builds:
- one surface mesh for arterials
- one surface mesh for locals
- one marking mesh for arterials only

Local roads should still render as roads, just without the bright centre and lane stripes. If a separate material helps, add a slightly darker local-road surface in `NeonMaterials.cs`.

**Step 2: Build**

```bash
dotnet build NeonTransit.sln
```

**Step 3: Visual verify**

Run the bounded debug scene.

Verify:
- arterials still read clearly from far zoom
- local streets are quieter and stop dominating the image
- the scene still fits the existing palette

**Step 4: Commit**

```bash
git add OrganicRoadGenerator.cs NeonMaterials.cs
git commit -m "adjust: reduce local road visual noise"
```

---

### Task 17: Smooth Only Degree-2 Road Chains

Smoothing still matters, but it has to stay away from junction nodes. The old draft for this task was too tied to `OrganicRoadGenerator.cs` and would have been awkward to test. Extract the math into a pure helper instead.

**Files:**
- Create: `Simulation/RoadSmoothing.cs`
- Create: `Tests/RoadSmoothingTests.cs`
- Modify: `OrganicRoadGenerator.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`

**Step 1: Write failing tests for the smoothing helper**

In `Tests/RoadSmoothingTests.cs`:

```csharp
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadSmoothingTests
{
    [Fact]
    public void SmoothChain_PreservesEndpoints()
    {
        var points = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(10f, 10f),
        };

        var result = RoadSmoothing.SmoothChain(points);

        Assert.Equal(points[0], result[0]);
        Assert.Equal(points[^1], result[^1]);
    }

    [Fact]
    public void SmoothChain_LeavesStraightLineOnAxis()
    {
        var points = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(20f, 0f),
        };

        var result = RoadSmoothing.SmoothChain(points);
        Assert.All(result, p => Assert.InRange(p.Y, -0.001f, 0.001f));
    }

    [Fact]
    public void ExtractChains_SkipsJunctionNodes()
    {
        var nodes = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(20f, 0f),
            new RoadSmoothing.Point2(10f, 10f),
        };

        var segments = new[]
        {
            new RoadSmoothing.Segment(0, 1),
            new RoadSmoothing.Segment(1, 2),
            new RoadSmoothing.Segment(1, 3),
        };

        var chains = RoadSmoothing.ExtractDegreeTwoChains(nodes, segments);

        Assert.Single(chains);
        Assert.Equal(new[] { 0, 1, 2 }, chains[0]);
    }
}
```

Add the helper to `Tests/NeonTransit.Tests.csproj`:

```xml
<Compile Include="..\Simulation\RoadSmoothing.cs" Link="RoadSmoothing.cs" />
```

**Step 2: Run the targeted tests**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~RoadSmoothing" -v m
```

Expected: fail because `RoadSmoothing` doesn't exist yet.

**Step 3: Implement `Simulation/RoadSmoothing.cs`**

Add a small pure helper with:

```csharp
namespace NeonTransit.Simulation;

public static class RoadSmoothing
{
    public readonly record struct Point2(float X, float Y);
    public readonly record struct Segment(int FromId, int ToId);

    public static List<Point2> SmoothChain(IReadOnlyList<Point2> points);
    public static List<List<int>> ExtractDegreeTwoChains(
        IReadOnlyList<Point2> nodes,
        IReadOnlyList<Segment> segments);
}
```

Keep chain extraction pure too. The goal is that the geometry math is testable without pulling Godot into the test project.

**Step 4: Integrate smoothing into `OrganicRoadGenerator.cs`**

After planarisation is complete:
- build adjacency for the road network,
- extract only degree-2 chains,
- smooth those chains in XZ,
- keep junction nodes fixed,
- re-sample terrain height for any new nodes before rendering.

Do not smooth through a junction. That's how you get soft-looking intersections that don't match the graph.

**Step 5: Run build and tests**

```bash
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

**Step 6: Visual verify**

Run the bounded debug scene.

Verify: roads curve more naturally, but junctions stay crisp and readable.

**Step 7: Commit**

```bash
git add Simulation/RoadSmoothing.cs Tests/RoadSmoothingTests.cs Tests/NeonTransit.Tests.csproj OrganicRoadGenerator.cs
git commit -m "feat: smooth degree-2 road chains"
```

---

### Task 18: Cap Pedestrian Building-Access Edge Distance

Buildings far from any sidewalk currently get a long bright access line stretching across the map. Cap the building-access edge at about 20 units. If the nearest sidewalk node is further than that, skip the connection.

See the design doc section "Impact on Existing Systems → PedestrianGraphBuilder."

**Files:**
- Modify: `Simulation/PedestrianGraphBuilder.cs`

**Step 1: Add the distance cap in `AttachBuildings(...)`**

At the top of the file:

```csharp
private const float MaxBuildingAccessDistance = 20f;
```

Then, inside `AttachBuildings(...)`, after `nearestSidewalkNodeId` is found:

```csharp
float dist = building.Position.DistanceTo(graph.Nodes[nearestSidewalkNodeId].Position);
if (dist > MaxBuildingAccessDistance)
{
    building.PedestrianNodeId = -1;
    buildings.All[i] = building;
    continue;
}
```

Keep the existing access-edge creation path unchanged for buildings that are close enough.

**Step 2: Build and run tests**

```bash
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

**Step 3: Visual verify**

Run the bounded debug scene.

Verify: no bright building-access lines stretch halfway across the map from isolated buildings.

**Step 4: Commit**

```bash
git add Simulation/PedestrianGraphBuilder.cs
git commit -m "fix: cap pedestrian building access edge distance"
```
