using Godot;
using NeonTransit.Simulation;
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
        var roadPositions = new List<Vector3>(roadNodes.Count);
        foreach (var roadNode in roadNodes)
        {
            roadPositions.Add(roadNode.Position);
        }

        var buildingPositions = new List<Vector3>(buildings.All.Count);
        foreach (var building in buildings.All)
        {
            buildingPositions.Add(building.Position);
        }

        var candidates = PoissonDiskSampler.Sample(
            width: citySize,
            height: citySize,
            minDistance: TreeMinDistance,
            seed: seed ^ 0x7733u,
            reject: point =>
            {
                float worldX = point.X - halfSize;
                float worldZ = point.Y - halfSize;
                float height = TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ);
                if (height < waterLevel)
                {
                    return true;
                }

                foreach (var roadPosition in roadPositions)
                {
                    float dx = worldX - roadPosition.X;
                    float dz = worldZ - roadPosition.Z;
                    if (dx * dx + dz * dz < MinRoadClearance * MinRoadClearance)
                    {
                        return true;
                    }
                }

                foreach (var buildingPosition in buildingPositions)
                {
                    float dx = worldX - buildingPosition.X;
                    float dz = worldZ - buildingPosition.Z;
                    if (dx * dx + dz * dz < MinBuildingClearance * MinBuildingClearance)
                    {
                        return true;
                    }
                }

                return false;
            });

        if (candidates.Count == 0)
        {
            return new Node3D { Name = "Trees" };
        }

        var random = new RandomNumberGenerator();
        random.Seed = seed ^ 0x7734u;

        var multiMesh = new MultiMesh
        {
            TransformFormat = MultiMesh.TransformFormatEnum.Transform3D,
            Mesh = CreateTreeMesh(),
            InstanceCount = candidates.Count,
        };

        for (int i = 0; i < candidates.Count; i++)
        {
            float worldX = candidates[i].X - halfSize;
            float worldZ = candidates[i].Y - halfSize;
            float y = TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ);

            float scale = random.RandfRange(0.6f, 1.4f);
            float heightJitter = random.RandfRange(0.8f, 1.5f);
            float rotation = random.RandfRange(0f, Mathf.Tau);

            Transform3D transform = Transform3D.Identity;
            transform = transform.Scaled(new Vector3(scale, scale * heightJitter, scale));
            transform = transform.Rotated(Vector3.Up, rotation);
            transform.Origin = new Vector3(worldX, y, worldZ);
            multiMesh.SetInstanceTransform(i, transform);
        }

        return new MultiMeshInstance3D
        {
            Name = "Trees",
            Multimesh = multiMesh,
            MaterialOverride = TreeMaterial(),
        };
    }

    private static ArrayMesh CreateTreeMesh()
    {
        var tool = new SurfaceTool();
        tool.Begin(Mesh.PrimitiveType.Triangles);

        float radius = 0.8f;
        float height = 2.5f;
        int sides = 8;
        Vector3 apex = new Vector3(0f, height, 0f);

        for (int i = 0; i < sides; i++)
        {
            float a0 = Mathf.Tau * i / sides;
            float a1 = Mathf.Tau * (i + 1) / sides;
            Vector3 p0 = new Vector3(Mathf.Cos(a0) * radius, 0f, Mathf.Sin(a0) * radius);
            Vector3 p1 = new Vector3(Mathf.Cos(a1) * radius, 0f, Mathf.Sin(a1) * radius);

            Vector3 normal = (p0 + p1).Normalized();
            normal.Y = radius / height;
            normal = normal.Normalized();

            tool.SetNormal(normal);
            tool.AddVertex(p0);
            tool.SetNormal(normal);
            tool.AddVertex(apex);
            tool.SetNormal(normal);
            tool.AddVertex(p1);
        }

        return tool.Commit();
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
