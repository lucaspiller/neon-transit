using Godot;
using NeonTransit.Simulation;

namespace NeonTransit;

public partial class CityGenerator : Node3D
{
    private const float TerrainFootprintScale = 1.35f;

    [Export] public float CitySize = 400.0f;
    [Export] public float TerrainHeightScale = 8.0f;
    [Export] public int TerrainSubdivisions = 160;
    [Export] public float WaterLevel = -2.0f;
    [Export] public float MinDistrictSpacing = 60.0f;

    public SceneDebugOptions DebugOptions { get; set; } = SceneDebugOptions.Disabled;
    public RoadGraph? Graph { get; private set; }
    public PedestrianGraph? PedestrianGraph { get; private set; }
    public BuildingRegistry? BuildingRegistry { get; private set; }

    public void Generate(uint seed)
    {
        // Clear previous city.
        foreach (var child in GetChildren())
        {
            child.QueueFree();
        }

        // Shared noise for terrain height sampling across all passes.
        FastNoiseLite noise = TerrainGenerator.CreateNoise(seed);

        float terrainSize = CitySize * TerrainFootprintScale;

        var terrain = TerrainGenerator.Generate(
            terrainSize,
            TerrainSubdivisions,
            TerrainHeightScale,
            seed);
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
            WaterLevel);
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
            CitySize,
            seed,
            noise,
            TerrainHeightScale,
            WaterLevel,
            roads.Nodes,
            roads.Segments,
            buildingRegistry);
        AddChild(trees);

        Graph = graph;
        PedestrianGraph = pedestrianGraph;
        BuildingRegistry = buildingRegistry;

        if (DebugOptions.Enabled)
        {
            LogDebugSummary(terrain, roads.RootNode, buildings);
        }

        GD.Print($"City generated with seed {seed}: terrain + water + roads + buildings + trees.");
    }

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
