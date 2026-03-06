using Godot;
using NeonTransit.Simulation;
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
        public int DistrictId;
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
        rng.Seed = seed ^ 0xACABu;

        var nodes = new List<RoadNode>();
        var segments = new List<RoadSegment>();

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

        var arterialEdges = BuildArterialConnections(districts, seed);
        foreach (var edge in arterialEdges)
        {
            AddArterialPolyline(
                nodes,
                segments,
                districtNodeIds[edge.From],
                districtNodeIds[edge.To],
                districts[edge.From],
                districts[edge.To],
                noise,
                heightScale,
                waterLevel,
                rng);
        }

        for (int districtIndex = 0; districtIndex < districts.Count; districtIndex++)
        {
            int density = districts[districtIndex].Type switch
            {
                DistrictType.Downtown => 6,
                DistrictType.Commercial => 5,
                DistrictType.Industrial => 3,
                DistrictType.Residential => 4,
                DistrictType.Leisure => 2,
                _ => 3,
            };

            BranchLocalStreets(
                nodes,
                segments,
                districtNodeIds[districtIndex],
                districts[districtIndex],
                density,
                citySize,
                noise,
                heightScale,
                waterLevel,
                rng);
        }

        SnapNearbyEndpoints(nodes, segments, SnapDistance);

        return new OrganicRoadNetwork
        {
            RootNode = RenderRoadMeshes(nodes, segments),
            Nodes = nodes,
            Segments = segments,
        };
    }

    private static List<GraphAlgorithms.WeightedEdge> BuildArterialConnections(
        List<District> districts,
        uint seed)
    {
        var allEdges = new List<GraphAlgorithms.WeightedEdge>();
        for (int i = 0; i < districts.Count; i++)
        {
            for (int j = i + 1; j < districts.Count; j++)
            {
                float distance = districts[i].Position.DistanceTo(districts[j].Position);
                allEdges.Add(new GraphAlgorithms.WeightedEdge(i, j, distance));
            }
        }

        return GraphAlgorithms.MstPlusExtraEdges(
            districts.Count,
            allEdges,
            0.30f,
            seed ^ 0xA470u);
    }

    private static void AddArterialPolyline(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int fromDistrictNodeId,
        int toDistrictNodeId,
        District fromDistrict,
        District toDistrict,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        RandomNumberGenerator rng)
    {
        Vector3 start = fromDistrict.Position;
        Vector3 end = toDistrict.Position;
        float totalDistance = start.DistanceTo(end);
        int waypointCount = Mathf.Max(1, Mathf.FloorToInt(totalDistance / ArterialWaypointInterval));

        int previousNodeId = fromDistrictNodeId;
        for (int waypointIndex = 1; waypointIndex <= waypointCount; waypointIndex++)
        {
            float t = (float)waypointIndex / (waypointCount + 1);
            Vector3 point = start.Lerp(end, t);

            Vector3 direction = (end - start).Normalized();
            Vector3 perpendicular = new Vector3(-direction.Z, 0f, direction.X);
            point += perpendicular * rng.RandfRange(-12f, 12f);

            float height = TerrainGenerator.SampleHeight(noise, heightScale, point.X, point.Z);
            if (height < waterLevel)
            {
                continue;
            }

            point.Y = height;
            int nodeId = nodes.Count;
            nodes.Add(new RoadNode
            {
                Id = nodeId,
                Position = point,
                IsArterial = true,
                IsDistrictCentre = false,
                DistrictId = -1,
            });

            segments.Add(new RoadSegment
            {
                FromNodeId = previousNodeId,
                ToNodeId = nodeId,
                IsArterial = true,
            });
            previousNodeId = nodeId;
        }

        segments.Add(new RoadSegment
        {
            FromNodeId = previousNodeId,
            ToNodeId = toDistrictNodeId,
            IsArterial = true,
        });
    }

    private static void BranchLocalStreets(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int centreNodeId,
        District district,
        int branchCount,
        float citySize,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        RandomNumberGenerator rng)
    {
        float halfSize = citySize / 2f;
        float angleStep = Mathf.Tau / branchCount;
        float baseAngle = rng.RandfRange(0f, Mathf.Tau);

        for (int branchIndex = 0; branchIndex < branchCount; branchIndex++)
        {
            float angle = baseAngle + branchIndex * angleStep + rng.RandfRange(-0.3f, 0.3f);
            Vector3 direction = new Vector3(Mathf.Cos(angle), 0f, Mathf.Sin(angle));
            int previousNodeId = centreNodeId;
            Vector3 position = district.Position;

            int segmentCount = rng.RandiRange(2, 4);
            for (int segmentIndex = 0; segmentIndex < segmentCount; segmentIndex++)
            {
                float length = LocalBranchLength + rng.RandfRange(-8f, 8f);
                Vector3 nextPosition = position + direction * length;

                float turn = rng.RandfRange(-0.4f, 0.4f);
                direction = new Vector3(
                    direction.X * Mathf.Cos(turn) - direction.Z * Mathf.Sin(turn),
                    0f,
                    direction.X * Mathf.Sin(turn) + direction.Z * Mathf.Cos(turn));

                if (Mathf.Abs(nextPosition.X) > halfSize * 0.95f ||
                    Mathf.Abs(nextPosition.Z) > halfSize * 0.95f)
                {
                    break;
                }

                float height = TerrainGenerator.SampleHeight(noise, heightScale, nextPosition.X, nextPosition.Z);
                if (height < waterLevel)
                {
                    break;
                }

                nextPosition.Y = height;
                int nodeId = nodes.Count;
                nodes.Add(new RoadNode
                {
                    Id = nodeId,
                    Position = nextPosition,
                    IsArterial = false,
                    IsDistrictCentre = false,
                    DistrictId = district.Id,
                });

                segments.Add(new RoadSegment
                {
                    FromNodeId = previousNodeId,
                    ToNodeId = nodeId,
                    IsArterial = false,
                });

                previousNodeId = nodeId;
                position = nextPosition;
            }
        }
    }

    private static void SnapNearbyEndpoints(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        float snapDistance)
    {
        var connectionCounts = new Dictionary<int, int>();
        foreach (var segment in segments)
        {
            connectionCounts[segment.FromNodeId] = connectionCounts.GetValueOrDefault(segment.FromNodeId) + 1;
            connectionCounts[segment.ToNodeId] = connectionCounts.GetValueOrDefault(segment.ToNodeId) + 1;
        }

        var leaves = new List<int>();
        foreach (var pair in connectionCounts)
        {
            if (pair.Value == 1 && !nodes[pair.Key].IsDistrictCentre)
            {
                leaves.Add(pair.Key);
            }
        }

        var snapped = new HashSet<int>();
        float snapDistanceSquared = snapDistance * snapDistance;
        foreach (int leafId in leaves)
        {
            if (snapped.Contains(leafId))
            {
                continue;
            }

            Vector3 leafPosition = nodes[leafId].Position;
            int bestTarget = -1;
            float bestDistanceSquared = snapDistanceSquared;

            for (int nodeIndex = 0; nodeIndex < nodes.Count; nodeIndex++)
            {
                if (nodeIndex == leafId || snapped.Contains(nodeIndex))
                {
                    continue;
                }

                float distanceSquared = leafPosition.DistanceSquaredTo(nodes[nodeIndex].Position);
                if (distanceSquared >= bestDistanceSquared)
                {
                    continue;
                }

                bool alreadyConnected = false;
                foreach (var segment in segments)
                {
                    if ((segment.FromNodeId == leafId && segment.ToNodeId == nodeIndex) ||
                        (segment.FromNodeId == nodeIndex && segment.ToNodeId == leafId))
                    {
                        alreadyConnected = true;
                        break;
                    }
                }

                if (alreadyConnected)
                {
                    continue;
                }

                bestDistanceSquared = distanceSquared;
                bestTarget = nodeIndex;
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
        List<RoadNode> nodes,
        List<RoadSegment> segments)
    {
        var root = new Node3D { Name = "Roads" };
        var surfaceMaterial = NeonMaterials.RoadSurface();
        var lineMaterial = NeonMaterials.RoadLaneLine();
        float totalWidth = LaneWidth * 2f + LaneGap + RoadShoulder * 2f;
        var surfaceTool = new SurfaceTool();
        surfaceTool.Begin(Mesh.PrimitiveType.Triangles);
        var lineTool = new SurfaceTool();
        lineTool.Begin(Mesh.PrimitiveType.Triangles);

        foreach (var segment in segments)
        {
            Vector3 start = nodes[segment.FromNodeId].Position;
            Vector3 end = nodes[segment.ToNodeId].Position;
            Vector3 direction = end - start;
            direction.Y = 0f;
            if (direction.LengthSquared() < 0.01f)
            {
                continue;
            }

            direction = direction.Normalized();
            Vector3 perpendicular = new Vector3(-direction.Z, 0f, direction.X);

            float h0 = start.Y + RoadElevation;
            float h1 = end.Y + RoadElevation;
            float width = segment.IsArterial ? totalWidth : totalWidth * 0.75f;

            AddLaneQuad(surfaceTool, start, end, perpendicular, 0f, width, h0, h1);

            float laneOffset = LaneWidth / 2f + LaneGap / 2f;
            float lineWidth = LaneWidth * 0.22f;
            AddLaneQuad(lineTool, start, end, perpendicular, -laneOffset, lineWidth, h0 + 0.03f, h1 + 0.03f);
            AddLaneQuad(lineTool, start, end, perpendicular, laneOffset, lineWidth, h0 + 0.03f, h1 + 0.03f);
            AddLaneQuad(lineTool, start, end, perpendicular, 0f, Mathf.Max(0.08f, LaneGap * 0.5f), h0 + 0.04f, h1 + 0.04f);
        }

        surfaceTool.SetMaterial(surfaceMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "RoadSurface",
            Mesh = surfaceTool.Commit(),
            MaterialOverride = surfaceMaterial,
        });

        lineTool.SetMaterial(lineMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "RoadMarkings",
            Mesh = lineTool.Commit(),
            MaterialOverride = lineMaterial,
        });

        return root;
    }

    private static void AddLaneQuad(
        SurfaceTool tool,
        Vector3 start,
        Vector3 end,
        Vector3 perpendicular,
        float lateralOffset,
        float width,
        float h0,
        float h1)
    {
        Vector3 centre0 = new Vector3(start.X, h0, start.Z) + perpendicular * lateralOffset;
        Vector3 centre1 = new Vector3(end.X, h1, end.Z) + perpendicular * lateralOffset;
        Vector3 side = perpendicular * (width / 2f);

        Vector3 a = centre0 - side;
        Vector3 b = centre0 + side;
        Vector3 c = centre1 + side;
        Vector3 d = centre1 - side;

        tool.SetNormal(Vector3.Up);
        tool.AddVertex(a);
        tool.SetNormal(Vector3.Up);
        tool.AddVertex(c);
        tool.SetNormal(Vector3.Up);
        tool.AddVertex(b);

        tool.SetNormal(Vector3.Up);
        tool.AddVertex(a);
        tool.SetNormal(Vector3.Up);
        tool.AddVertex(d);
        tool.SetNormal(Vector3.Up);
        tool.AddVertex(c);
    }
}
