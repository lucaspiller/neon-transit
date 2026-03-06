using Godot;
using NeonTransit.Simulation;
using System.Globalization;
using System.Collections.Generic;

namespace NeonTransit;

public partial class CityGenerator : Node3D
{
    private const float TerrainFootprintScale = 1.35f;
    private uint _lastSeed;
    private TriangulatedHeightField _terrainHeightField = null!;

    [Export] public float CitySize = 400.0f;
    [Export] public float TerrainHeightScale = 8.0f;
    [Export] public int TerrainSubdivisions = 160;
    [Export] public float WaterLevel = -2.0f;
    [Export] public float MinDistrictSpacing = 60.0f;

    public SceneDebugOptions DebugOptions { get; set; } = SceneDebugOptions.Disabled;
    public RoadGraph? Graph { get; private set; }
    public PedestrianGraph? PedestrianGraph { get; private set; }
    public BuildingRegistry? BuildingRegistry { get; private set; }
    public OrganicRoadGenerator.OrganicRoadNetwork? RoadNetwork { get; private set; }

    public void Generate(uint seed)
    {
        _lastSeed = seed;

        // Clear previous city.
        foreach (var child in GetChildren())
        {
            child.QueueFree();
        }

        // Shared noise for terrain height sampling across all passes.
        FastNoiseLite noise = TerrainGenerator.CreateNoise(seed);

        float terrainSize = DecorationFootprints.TreePlacementSize(CitySize, TerrainFootprintScale);
        _terrainHeightField = TerrainGenerator.CreateHeightField(
            terrainSize,
            TerrainSubdivisions,
            TerrainHeightScale,
            seed);

        var terrain = TerrainGenerator.Generate(_terrainHeightField);
        AddChild(terrain);

        var water = WaterGenerator.Generate(terrainSize, WaterLevel);
        AddChild(water);

        var districts = DistrictGenerator.Generate(
            CitySize,
            MinDistrictSpacing,
            seed,
            noise,
            TerrainHeightScale,
            WaterLevel);

        var roads = OrganicRoadGenerator.Generate(
            CitySize,
            districts,
            seed,
            noise,
            TerrainHeightScale,
            WaterLevel,
            _terrainHeightField.Sample);
        AddChild(roads.RootNode);

        var graph = RoadGraphBuilder.Build(roads, seed);
        var buildingRegistry = new BuildingRegistry();

        var buildings = BuildingGenerator.Generate(
            roads,
            districts,
            CitySize,
            seed,
            noise,
            TerrainHeightScale,
            WaterLevel,
            graph,
            buildingRegistry);
        AddChild(buildings);

        var pedestrianGraph = PedestrianGraphBuilder.Build(graph, buildingRegistry);
        AddChild(PedestrianPathGenerator.Render(pedestrianGraph));

        var trees = TreeGenerator.Generate(
            terrainSize,
            CitySize,
            seed,
            noise,
            TerrainHeightScale,
            WaterLevel,
            roads.Nodes,
            roads.Segments,
            roads.SegmentProfiles,
            buildingRegistry);
        AddChild(trees);

        Graph = graph;
        PedestrianGraph = pedestrianGraph;
        BuildingRegistry = buildingRegistry;
        RoadNetwork = roads;

        if (DebugOptions.Enabled)
        {
            LogDebugSummary(terrain, roads.RootNode, buildings);
        }

        GD.Print($"City generated with seed {seed}: terrain + water + roads + buildings + trees.");
    }

    public RoadClearanceReport ValidateRoadClearance(
        float longitudinalStep = 1.0f,
        int lateralSamples = 7,
        int maxViolations = 32)
    {
        if (!RoadNetwork.HasValue)
        {
            return new RoadClearanceReport(0, 0.0f, "[debug-road-clearance] no road network");
        }

        OrganicRoadGenerator.OrganicRoadNetwork network = RoadNetwork.Value;
        var strips = new List<RoadClearanceValidator.RoadStrip>(network.Segments.Count);

        for (int i = 0; i < network.Segments.Count; i++)
        {
            OrganicRoadGenerator.RoadSegment segment = network.Segments[i];
            var profile = new List<RoadClearanceValidator.Point3>(network.SegmentProfiles[i].Count);
            foreach (Vector3 point in network.SegmentProfiles[i])
            {
                profile.Add(new RoadClearanceValidator.Point3(point.X, point.Y, point.Z));
            }

            strips.Add(new RoadClearanceValidator.RoadStrip(
                $"segment[{i}]",
                profile,
                OrganicRoadGenerator.SurfaceWidth(segment.IsArterial)));
        }

        List<RoadClearanceValidator.Violation> violations = RoadClearanceValidator.FindViolations(
            strips,
            _terrainHeightField.Sample,
            longitudinalStep: longitudinalStep,
            lateralSamples: lateralSamples,
            terrainTolerance: 0.01f,
            maxViolations: maxViolations);

        float worstPenetration = 0.0f;
        foreach (RoadClearanceValidator.Violation violation in violations)
        {
            worstPenetration = Mathf.Max(worstPenetration, violation.TerrainY - violation.RoadY);
        }

        string summary = violations.Count == 0
            ? "[debug-road-clearance] violations=0"
            : string.Format(
                CultureInfo.InvariantCulture,
                "[debug-road-clearance] violations={0} worst_penetration={1:0.###} first_strip={2} first_pos=({3:0.##},{4:0.##}) road_y={5:0.###} terrain_y={6:0.###}",
                violations.Count,
                worstPenetration,
                violations[0].StripId,
                violations[0].X,
                violations[0].Z,
                violations[0].RoadY,
                violations[0].TerrainY);

        return new RoadClearanceReport(violations.Count, worstPenetration, summary);
    }

    public readonly record struct RoadClearanceReport(
        int ViolationCount,
        float WorstPenetration,
        string Summary);

    private void LogDebugSummary(Node3D terrain, Node3D roads, Node3D buildings)
    {
        int terrainMeshCount = CountMeshInstances(terrain);
        int roadMeshCount = CountMeshInstances(roads);
        int buildingMeshCount = CountMeshInstances(buildings);
        MeshInstance3D? terrainSurface = terrain.GetNodeOrNull<MeshInstance3D>("TerrainSurface");
        string terrainInfo = terrainSurface?.Mesh is Mesh mesh
            ? $"children={terrain.GetChildCount()} mesh_instances={terrainMeshCount} surfaces={mesh.GetSurfaceCount()} aabb={mesh.GetAabb()}"
            : $"children={terrain.GetChildCount()} mesh_instances={terrainMeshCount}";

        GD.Print($"[debug-scene] terrain: {terrainInfo}");
        GD.Print($"[debug-scene] roads: children={roads.GetChildCount()} mesh_instances={roadMeshCount}");
        GD.Print($"[debug-scene] buildings: children={buildings.GetChildCount()} mesh_instances={buildingMeshCount}");
    }

    private static int CountMeshInstances(Node node)
    {
        int count = node is MeshInstance3D ? 1 : 0;
        foreach (Node child in node.GetChildren())
        {
            count += CountMeshInstances(child);
        }

        return count;
    }
}
