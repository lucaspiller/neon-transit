using Godot;
using NeonTransit.Simulation;

namespace NeonTransit;

public partial class CityGenerator : Node3D
{
    private const float TerrainFootprintScale = 1.35f;

    [Export] public float CitySize = 120.0f;
    [Export] public int GridLines = 10;
    [Export] public int TerrainSubdivisions = 64;
    [Export] public float TerrainHeightScale = 3.0f;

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
        var noise = new FastNoiseLite();
        noise.Seed = (int)seed;
        noise.NoiseType = FastNoiseLite.NoiseTypeEnum.Perlin;
        noise.Frequency = 0.01f;
        noise.FractalOctaves = 3;

        // Pass 1: Terrain
        var terrain = TerrainGenerator.Generate(
            CitySize * TerrainFootprintScale,
            TerrainSubdivisions,
            TerrainHeightScale,
            seed);
        AddChild(terrain);

        // Pass 2: Roads
        var roads = RoadGenerator.Generate(CitySize, GridLines, seed, noise, TerrainHeightScale);
        if (!DebugOptions.HideRoads)
        {
            AddChild(roads.RootNode);
        }

        // Build simulation graph before placing buildings so building metadata can reference it.
        var graph = RoadGraphBuilder.Build(roads, noise, TerrainHeightScale, seed);
        var buildingRegistry = new BuildingRegistry();

        // Pass 3-4: Buildings (lot subdivision + placement)
        var buildings = BuildingGenerator.Generate(
            roads,
            CitySize,
            seed,
            noise,
            TerrainHeightScale,
            graph,
            buildingRegistry);
        if (!DebugOptions.HideBuildings)
        {
            AddChild(buildings);
        }

        var pedestrianGraph = PedestrianGraphBuilder.Build(graph, buildingRegistry);
        AddChild(PedestrianPathGenerator.Render(pedestrianGraph));

        Graph = graph;
        PedestrianGraph = pedestrianGraph;
        BuildingRegistry = buildingRegistry;

        if (DebugOptions.Enabled)
        {
            LogDebugSummary(terrain, roads.RootNode, buildings);
        }

        GD.Print($"City generated with seed {seed}: terrain + roads + buildings.");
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
