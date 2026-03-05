using Godot;
using NeonTransit.Simulation;
using System.Collections.Generic;

namespace NeonTransit;

public static class BuildingGenerator
{
    private const float RoadSetback = 2.2f;
    private const float BuildingFootprintScale = 0.72f;
    private const float EmptyLotChance = 0.12f;

    /// <param name="roads">The road network (for grid lines and active segments).</param>
    /// <param name="citySize">City width/depth.</param>
    /// <param name="seed">Generation seed.</param>
    /// <param name="noise">Shared noise for terrain height.</param>
    /// <param name="heightScale">Terrain height scale.</param>
    public static Node3D Generate(
        RoadGenerator.RoadNetwork roads,
        float citySize,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        RoadGraph graph,
        BuildingRegistry registry)
    {
        var root = new Node3D { Name = "Buildings" };
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xB1D1;

        float[] xLines = roads.XLines;
        float[] zLines = roads.ZLines;
        float cityCentreX = 0;
        float cityCentreZ = 0;
        float maxDist = citySize * 0.6f; // for height falloff

        int buildingIndex = 0;

        // Iterate over each block (space between adjacent grid lines).
        for (int bz = 0; bz < zLines.Length - 1; bz++)
        {
            for (int bx = 0; bx < xLines.Length - 1; bx++)
            {
                float x0 = xLines[bx];
                float x1 = xLines[bx + 1];
                float z0 = zLines[bz];
                float z1 = zLines[bz + 1];

                float blockW = x1 - x0;
                float blockD = z1 - z0;

                // Skip blocks that are too small.
                if (blockW < 3.0f || blockD < 3.0f) continue;

                float margin = RoadSetback; // setback from road

                // Subdivide into lots.
                var lots = SubdivideBlock(rng, x0 + margin, z0 + margin,
                    blockW - margin * 2, blockD - margin * 2);

                foreach (var lot in lots)
                {
                    if (rng.Randf() < EmptyLotChance)
                    {
                        continue;
                    }

                    float cx = lot.X + lot.Width / 2.0f;
                    float cz = lot.Z + lot.Depth / 2.0f;

                    // Height driven by distance from centre + noise.
                    float dist = Mathf.Sqrt((cx - cityCentreX) * (cx - cityCentreX) +
                                            (cz - cityCentreZ) * (cz - cityCentreZ));
                    float distFactor = Mathf.Clamp(1.0f - dist / maxDist, 0.1f, 1.0f);
                    float baseHeight = rng.RandfRange(3.0f, 8.0f) + distFactor * rng.RandfRange(5.0f, 25.0f);
                    BuildingType buildingType = ChooseBuildingType(rng, noise, cx, cz, dist, maxDist);

                    float terrainY = TerrainGenerator.SampleHeight(noise, heightScale, cx, cz);
                    var buildingPos = new Vector3(cx, terrainY, cz);

                    Color accent = NeonMaterials.PaletteColor(buildingIndex);
                    var building = CreateBuilding(lot.Width * BuildingFootprintScale, lot.Depth * BuildingFootprintScale, baseHeight,
                        terrainY, accent, baseHeight > 15.0f);

                    building.Position = buildingPos;
                    root.AddChild(building);

                    int buildingId = registry.All.Count;
                    registry.Add(new BuildingInfo
                    {
                        Id = buildingId,
                        Type = buildingType,
                        Position = buildingPos,
                        NearestNodeId = graph.NearestNode(buildingPos),
                        Capacity = CapacityFor(buildingType, rng),
                    });

                    buildingIndex++;
                }
            }
        }

        return root;
    }

    private static BuildingType ChooseBuildingType(
        RandomNumberGenerator rng,
        FastNoiseLite noise,
        float x,
        float z,
        float dist,
        float maxDist)
    {
        float distRatio = maxDist > 0.0f ? dist / maxDist : 1.0f;
        float roll = Mathf.Clamp(rng.Randf() + noise.GetNoise2D(x, z) * 0.1f, 0.0f, 0.999f);

        if (distRatio > 0.6f)
        {
            if (roll < 0.8f) return BuildingType.Residential;
            if (roll < 0.9f) return BuildingType.Commercial;
            return BuildingType.Leisure;
        }

        if (distRatio < 0.3f)
        {
            if (roll < 0.2f) return BuildingType.Residential;
            if (roll < 0.8f) return BuildingType.Commercial;
            return BuildingType.Leisure;
        }

        if (roll < 0.4f) return BuildingType.Residential;
        if (roll < 0.7f) return BuildingType.Commercial;
        return BuildingType.Leisure;
    }

    private static int CapacityFor(BuildingType buildingType, RandomNumberGenerator rng)
    {
        return buildingType switch
        {
            BuildingType.Residential => rng.RandiRange(2, 8),
            BuildingType.Commercial => rng.RandiRange(5, 20),
            BuildingType.Leisure => rng.RandiRange(10, 50),
            _ => 0,
        };
    }

    private struct Lot
    {
        public float X, Z, Width, Depth;
    }

    private static List<Lot> SubdivideBlock(RandomNumberGenerator rng, float x, float z, float w, float d)
    {
        var lots = new List<Lot>();

        // Decide how many subdivisions (1-3 per axis based on block size).
        int xDivs = w > 12.0f ? rng.RandiRange(2, 3) : (w > 6.0f ? rng.RandiRange(1, 2) : 1);
        int zDivs = d > 12.0f ? rng.RandiRange(2, 3) : (d > 6.0f ? rng.RandiRange(1, 2) : 1);

        float lotW = w / xDivs;
        float lotD = d / zDivs;

        for (int iz = 0; iz < zDivs; iz++)
        {
            for (int ix = 0; ix < xDivs; ix++)
            {
                lots.Add(new Lot
                {
                    X = x + ix * lotW,
                    Z = z + iz * lotD,
                    Width = lotW,
                    Depth = lotD,
                });
            }
        }

        return lots;
    }

    private static Node3D CreateBuilding(float width, float depth, float height,
        float terrainY, Color accent, bool hasSetback)
    {
        var building = new Node3D();

        float baseHeight = hasSetback ? height * 0.65f : height;
        float setbackHeight = height - baseHeight;
        float setbackInset = 0.3f; // how much narrower the setback portion is per side

        // Base box
        var baseMesh = CreateBox(width, baseHeight, depth);
        var baseInst = new MeshInstance3D
        {
            Mesh = baseMesh,
            MaterialOverride = NeonMaterials.BuildingBody(accent),
            Position = new Vector3(0, baseHeight / 2.0f, 0),
        };
        building.AddChild(baseInst);

        // Edge wireframe overlay for neon glow — use a slightly larger box with wireframe.
        var edgeMesh = CreateBox(width + 0.05f, baseHeight + 0.05f, depth + 0.05f);
        var edgeInst = new MeshInstance3D
        {
            Mesh = edgeMesh,
            MaterialOverride = CreateWireframeMaterial(accent),
            Position = new Vector3(0, baseHeight / 2.0f, 0),
        };
        building.AddChild(edgeInst);

        // Setback portion
        if (hasSetback && setbackHeight > 1.0f)
        {
            float sw = width - setbackInset * 2;
            float sd = depth - setbackInset * 2;
            if (sw > 0.5f && sd > 0.5f)
            {
                Color setbackAccent = NeonMaterials.PaletteColor(
                    (int)(accent.R * 1000) + 1); // different accent
                var setbackMesh = CreateBox(sw, setbackHeight, sd);
                var setbackInst = new MeshInstance3D
                {
                    Mesh = setbackMesh,
                    MaterialOverride = NeonMaterials.BuildingBody(setbackAccent),
                    Position = new Vector3(0, baseHeight + setbackHeight / 2.0f, 0),
                };
                building.AddChild(setbackInst);

                var setbackEdge = CreateBox(sw + 0.05f, setbackHeight + 0.05f, sd + 0.05f);
                var setbackEdgeInst = new MeshInstance3D
                {
                    Mesh = setbackEdge,
                    MaterialOverride = CreateWireframeMaterial(setbackAccent),
                    Position = new Vector3(0, baseHeight + setbackHeight / 2.0f, 0),
                };
                building.AddChild(setbackEdgeInst);
            }
        }

        return building;
    }

    private static BoxMesh CreateBox(float width, float height, float depth)
    {
        return new BoxMesh
        {
            Size = new Vector3(width, height, depth),
        };
    }

    private static StandardMaterial3D CreateWireframeMaterial(Color accent)
    {
        // Wireframe rendering: use a transparent material that only renders edges.
        // In Godot, we can approximate this with a semi-transparent emissive material
        // on a slightly-oversized mesh — not true wireframe, but reads as glowing edges
        // from a distance with bloom.
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(accent.R, accent.G, accent.B, 0.15f),
            EmissionEnabled = true,
            Emission = accent,
            EmissionEnergyMultiplier = 2.0f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };
    }
}
