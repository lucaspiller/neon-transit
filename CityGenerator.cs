using Godot;

namespace NeonTransit;

public partial class CityGenerator : Node3D
{
    [Export] public float CitySize = 120.0f;
    [Export] public int GridLines = 10;
    [Export] public int TerrainSubdivisions = 64;
    [Export] public float TerrainHeightScale = 3.0f;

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
        var terrain = TerrainGenerator.Generate(CitySize, TerrainSubdivisions, TerrainHeightScale, seed);
        AddChild(terrain);

        // Pass 2: Roads
        var roads = RoadGenerator.Generate(CitySize, GridLines, seed, noise, TerrainHeightScale);
        AddChild(roads.RootNode);

        // Pass 3-4: Buildings (lot subdivision + placement)
        var buildings = BuildingGenerator.Generate(roads, CitySize, seed, noise, TerrainHeightScale);
        AddChild(buildings);

        GD.Print($"City generated with seed {seed}: terrain + roads + buildings.");
    }
}
