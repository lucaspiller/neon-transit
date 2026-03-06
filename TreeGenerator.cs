using Godot;
using NeonTransit.Simulation;
using System.Collections.Generic;

namespace NeonTransit;

public static class TreeGenerator
{
    private const float TreeMinDistance = 4f;
    private const float MinRoadNodeClearance = 5f;
    private const float MinBuildingClearance = 3f;
    public const float RoadsideBuffer = 2f;

    public static Node3D Generate(
        float placementSize,
        float densityReferenceSize,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        List<OrganicRoadGenerator.RoadNode> roadNodes,
        List<OrganicRoadGenerator.RoadSegment> roadSegments,
        List<List<Vector3>> roadProfiles,
        BuildingRegistry buildings)
    {
        float halfSize = placementSize / 2f;
        var roadPositions = new List<Vector3>(roadNodes.Count);
        foreach (var roadNode in roadNodes)
        {
            roadPositions.Add(roadNode.Position);
        }

        var roadStrips = new List<(List<TreePlacementRules.Point2> Profile, float Width, TreePlacementRules.Bounds2 Bounds)>(roadSegments.Count);
        for (int i = 0; i < roadSegments.Count; i++)
        {
            var profile = new List<TreePlacementRules.Point2>();
            if (i < roadProfiles.Count && roadProfiles[i].Count > 0)
            {
                foreach (Vector3 point in roadProfiles[i])
                {
                    profile.Add(new TreePlacementRules.Point2(point.X, point.Z));
                }
            }
            else
            {
                Vector3 start = roadNodes[roadSegments[i].FromNodeId].Position;
                Vector3 end = roadNodes[roadSegments[i].ToNodeId].Position;
                profile.Add(new TreePlacementRules.Point2(start.X, start.Z));
                profile.Add(new TreePlacementRules.Point2(end.X, end.Z));
            }

            float width = OrganicRoadGenerator.SurfaceWidth(roadSegments[i].IsArterial);
            roadStrips.Add((profile, width, TreePlacementRules.ExpandedBounds(profile, width, RoadsideBuffer)));
        }

        var buildingPositions = new List<Vector3>(buildings.All.Count);
        foreach (var building in buildings.All)
        {
            buildingPositions.Add(building.Position);
        }

        float densityScale = Mathf.Max(placementSize / Mathf.Max(densityReferenceSize, 1f), 1f);
        float minDistance = TreeMinDistance * densityScale;
        var candidates = PoissonDiskSampler.Sample(
            width: placementSize,
            height: placementSize,
            minDistance: minDistance,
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
                    if (dx * dx + dz * dz < MinRoadNodeClearance * MinRoadNodeClearance)
                    {
                        return true;
                    }
                }

                var worldPoint = new TreePlacementRules.Point2(worldX, worldZ);
                foreach (var roadStrip in roadStrips)
                {
                    if (!roadStrip.Bounds.Contains(worldPoint))
                    {
                        continue;
                    }

                    if (TreePlacementRules.IsWithinRoadBuffer(worldPoint, roadStrip.Profile, roadStrip.Width, RoadsideBuffer))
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
        return NeonMaterials.TreeFoliage();
    }
}
