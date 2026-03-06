using Godot;
using NeonTransit.Simulation;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit;

public static class BuildingGenerator
{
    private const float RoadSetback = 4.0f;
    private const float MinBuildingSpacing = 4.5f;
    private const float MaxSlope = 0.45f;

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
    {
        var root = new Node3D { Name = "Buildings" };
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xB1D1;

        int buildingIndex = 0;
        var placedPositions = new List<Vector3>();

        foreach (var segment in roads.Segments
            .OrderByDescending(segment => segment.IsArterial)
            .ThenBy(segment => Mathf.Min(segment.FromNodeId, segment.ToNodeId))
            .ThenBy(segment => Mathf.Max(segment.FromNodeId, segment.ToNodeId)))
        {
            Vector3 start = roads.Nodes[segment.FromNodeId].Position;
            Vector3 end = roads.Nodes[segment.ToNodeId].Position;
            Vector3 direction = end - start;
            direction.Y = 0f;
            float segmentLength = direction.Length();
            if (segmentLength < 1f)
            {
                continue;
            }

            direction /= segmentLength;
            Vector3 perpendicular = new Vector3(-direction.Z, 0f, direction.X);
            int nearestDistrict = FindNearestDistrict(start.Lerp(end, 0.5f), districts);
            DistrictType districtType = nearestDistrict >= 0 ? districts[nearestDistrict].Type : DistrictType.Residential;
            float density = DensityForDistrict(districtType);
            float spacing = Mathf.Clamp(6f / density, 2.5f, 10f);
            int count = Mathf.Max(1, Mathf.FloorToInt(segmentLength / spacing));

            for (int side = -1; side <= 1; side += 2)
            {
                for (int i = 0; i < count; i++)
                {
                    if (rng.Randf() > density)
                    {
                        continue;
                    }

                    float t = (i + 0.5f) / count;
                    Vector3 roadPosition = start.Lerp(end, t);
                    float setback = RoadSetback + rng.RandfRange(0f, 2f);
                    Vector3 buildingPos = roadPosition + perpendicular * side * setback;
                    float terrainY = TerrainGenerator.SampleHeight(noise, heightScale, buildingPos.X, buildingPos.Z);
                    if (terrainY < waterLevel || IsTooSteep(noise, heightScale, buildingPos.X, buildingPos.Z))
                    {
                        continue;
                    }

                    buildingPos.Y = terrainY;
                    if (IsTooClose(buildingPos, placedPositions, MinBuildingSpacing))
                    {
                        continue;
                    }

                    Vector2 footprint = FootprintForDistrict(districtType, rng);
                    float height = HeightForDistrict(districtType, rng);
                    bool isLandmark = districtType == DistrictType.Downtown && height > 18f && buildingIndex % 7 == 0;
                    BuildingType buildingType = ChooseBuildingType(districtType, rng);

                    var building = CreateBuilding(
                        footprint.X,
                        footprint.Y,
                        height,
                        isLandmark,
                        height > 15.0f);

                    building.Position = buildingPos;
                    root.AddChild(building);
                    placedPositions.Add(buildingPos);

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

    private static int FindNearestDistrict(Vector3 position, List<District> districts)
    {
        int nearestIndex = -1;
        float nearestDistanceSquared = float.MaxValue;
        for (int i = 0; i < districts.Count; i++)
        {
            float distanceSquared = position.DistanceSquaredTo(districts[i].Position);
            if (distanceSquared < nearestDistanceSquared)
            {
                nearestDistanceSquared = distanceSquared;
                nearestIndex = i;
            }
        }

        return nearestIndex;
    }

    private static float DensityForDistrict(DistrictType districtType)
    {
        return districtType switch
        {
            DistrictType.Downtown => 0.85f,
            DistrictType.Commercial => 0.72f,
            DistrictType.Residential => 0.55f,
            DistrictType.Industrial => 0.45f,
            DistrictType.Leisure => 0.35f,
            _ => 0.5f,
        };
    }

    private static BuildingType ChooseBuildingType(DistrictType districtType, RandomNumberGenerator rng)
    {
        float roll = rng.Randf();
        return districtType switch
        {
            DistrictType.Downtown => roll < 0.75f ? BuildingType.Commercial : BuildingType.Leisure,
            DistrictType.Commercial => roll < 0.65f ? BuildingType.Commercial : BuildingType.Leisure,
            DistrictType.Industrial => roll < 0.60f ? BuildingType.Commercial : BuildingType.Residential,
            DistrictType.Leisure => roll < 0.70f ? BuildingType.Leisure : BuildingType.Commercial,
            _ => roll < 0.75f ? BuildingType.Residential : BuildingType.Commercial,
        };
    }

    private static Vector2 FootprintForDistrict(DistrictType districtType, RandomNumberGenerator rng)
    {
        return districtType switch
        {
            DistrictType.Downtown => new Vector2(rng.RandfRange(4.0f, 7.5f), rng.RandfRange(4.0f, 7.5f)),
            DistrictType.Commercial => new Vector2(rng.RandfRange(3.5f, 6.5f), rng.RandfRange(3.5f, 6.5f)),
            DistrictType.Industrial => new Vector2(rng.RandfRange(5.0f, 8.5f), rng.RandfRange(4.5f, 8.0f)),
            DistrictType.Leisure => new Vector2(rng.RandfRange(3.0f, 5.5f), rng.RandfRange(3.0f, 5.5f)),
            _ => new Vector2(rng.RandfRange(3.5f, 6.0f), rng.RandfRange(3.5f, 6.0f)),
        };
    }

    private static float HeightForDistrict(DistrictType districtType, RandomNumberGenerator rng)
    {
        return districtType switch
        {
            DistrictType.Downtown => rng.RandfRange(14f, 34f),
            DistrictType.Commercial => rng.RandfRange(10f, 22f),
            DistrictType.Industrial => rng.RandfRange(6f, 14f),
            DistrictType.Leisure => rng.RandfRange(4f, 10f),
            _ => rng.RandfRange(5f, 13f),
        };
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

    private static bool IsTooSteep(FastNoiseLite noise, float heightScale, float x, float z)
    {
        const float sampleStep = 2f;
        float east = TerrainGenerator.SampleHeight(noise, heightScale, x + sampleStep, z);
        float west = TerrainGenerator.SampleHeight(noise, heightScale, x - sampleStep, z);
        float north = TerrainGenerator.SampleHeight(noise, heightScale, x, z + sampleStep);
        float south = TerrainGenerator.SampleHeight(noise, heightScale, x, z - sampleStep);
        float slope = (Mathf.Abs(east - west) + Mathf.Abs(north - south)) / (4f * sampleStep);
        return slope > MaxSlope;
    }

    private static bool IsTooClose(Vector3 position, List<Vector3> others, float minDistance)
    {
        float minDistanceSquared = minDistance * minDistance;
        foreach (var other in others)
        {
            if (position.DistanceSquaredTo(other) < minDistanceSquared)
            {
                return true;
            }
        }

        return false;
    }

    private static Node3D CreateBuilding(float width, float depth, float height, bool isLandmark, bool hasSetback)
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
            MaterialOverride = NeonMaterials.BuildingBody(),
            Position = new Vector3(0, baseHeight / 2.0f, 0),
        };
        building.AddChild(baseInst);

        // Setback portion
        if (hasSetback && setbackHeight > 1.0f)
        {
            float sw = width - setbackInset * 2;
            float sd = depth - setbackInset * 2;
            if (sw > 0.5f && sd > 0.5f)
            {
                var setbackMesh = CreateBox(sw, setbackHeight, sd);
                var setbackInst = new MeshInstance3D
                {
                    Mesh = setbackMesh,
                    MaterialOverride = NeonMaterials.BuildingBody(isLandmark),
                    Position = new Vector3(0, baseHeight + setbackHeight / 2.0f, 0),
                };
                building.AddChild(setbackInst);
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
}
