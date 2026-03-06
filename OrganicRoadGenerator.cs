using Godot;
using NeonTransit.Simulation;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;

namespace NeonTransit;

public static partial class OrganicRoadGenerator
{
    private const float ArterialWaypointInterval = 30f;
    private const float LocalBranchLength = 25f;
    private const float SnapDistance = 15f;
    private const float RoadRenderStepLength = 15f;
    private const float ParallelRoadEndpointExclusionDistance = 7.5f;
    private const float ParallelRoadSpacingBuffer = 0.35f;
    private const float ParallelRoadAngleThreshold = Mathf.Pi / 8f;
    private const float MinimumIntersectionSpacing = 14f;
    private const float IntersectionApproachIgnoreDistance = 7.5f;
    private const float MinimumResolvedLeafSegmentLength = 8f;
    private const int MaximumResolvedIntersectionDegree = 5;

    public static OrganicRoadNetwork Generate(
        float citySize,
        List<District> districts,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        Func<float, float, float>? sampleTerrainHeight = null)
    {
        sampleTerrainHeight ??= (x, z) => TerrainGenerator.SampleHeight(noise, heightScale, x, z);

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
                sampleTerrainHeight,
                waterLevel,
                rng);
        }

        var arterialAdjacency = BuildSegmentAdjacency(segments);
        for (int nodeIndex = 0; nodeIndex < nodes.Count; nodeIndex++)
        {
            if (!nodes[nodeIndex].IsArterial)
            {
                continue;
            }

            int districtId = ResolveDistrictId(nodes[nodeIndex], districts);
            District district = districts[districtId];
            int density = district.Type switch
            {
                DistrictType.Downtown => 6,
                DistrictType.Commercial => 5,
                DistrictType.Industrial => 3,
                DistrictType.Residential => 4,
                DistrictType.Leisure => 2,
                _ => 3,
            };

            foreach (float heading in GetArterialHeadings(nodes, segments, arterialAdjacency, nodeIndex))
            {
                BranchLocalStreets(
                    nodes,
                    segments,
                    nodes[nodeIndex].Position,
                    districtId,
                    heading,
                    Math.Max(1, density / 2),
                    citySize,
                    sampleTerrainHeight,
                    waterLevel,
                    rng);
            }
        }

        SnapNearbyEndpoints(nodes, segments, SnapDistance);
        PlanarizeRoadNetwork(nodes, segments, sampleTerrainHeight);
        SmoothRoadChains(nodes, segments, sampleTerrainHeight);
        RaiseNodesForSurfaceClearance(nodes, segments, sampleTerrainHeight);
        List<List<Vector3>> segmentProfiles = BuildSegmentProfiles(nodes, segments, sampleTerrainHeight);

        return new OrganicRoadNetwork
        {
            RootNode = RenderRoadMeshes(segments, segmentProfiles),
            Nodes = nodes,
            Segments = segments,
            SegmentProfiles = segmentProfiles,
        };
    }

    private static List<GraphAlgorithms.WeightedEdge> BuildArterialConnections(
        List<District> districts,
        uint seed)
    {
        var districtPoints = new List<OrganicRoadTopology.DistrictPoint>(districts.Count);
        foreach (District district in districts)
        {
            districtPoints.Add(new OrganicRoadTopology.DistrictPoint(
                district.Id,
                district.Position.X,
                district.Position.Z));
        }

        return OrganicRoadTopology.BuildArterialEdgeSet(
            districtPoints,
            seed,
            maxNeighboursPerDistrict: Math.Min(3, Math.Max(1, districts.Count - 1)),
            extraEdgeRatio: 0.30f);
    }

    private static void AddArterialPolyline(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int fromDistrictNodeId,
        int toDistrictNodeId,
        District fromDistrict,
        District toDistrict,
        Func<float, float, float> sampleTerrainHeight,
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

            float height = sampleTerrainHeight(point.X, point.Z);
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
                Class = RoadClass.Medium,
            });
            previousNodeId = nodeId;
        }

        segments.Add(new RoadSegment
        {
            FromNodeId = previousNodeId,
            ToNodeId = toDistrictNodeId,
            IsArterial = true,
            Class = RoadClass.Medium,
        });
    }

    private static void BranchLocalStreets(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Vector3 origin,
        int districtId,
        float referenceHeading,
        int branchPairs,
        float citySize,
        Func<float, float, float> sampleTerrainHeight,
        float waterLevel,
        RandomNumberGenerator rng)
    {
        float halfSize = citySize / 2f;
        int startNodeId = FindNodeId(nodes, origin);
        if (startNodeId < 0)
        {
            return;
        }

        int branchSeed = (int)(rng.Randi() ^ (uint)startNodeId ^ (uint)(districtId << 8));
        foreach (float branchAngle in BranchDirectionPlanner.BuildPrimaryAngles(referenceHeading, branchPairs, branchSeed))
        {
            if (CreatesAcuteJunction(nodes, segments, startNodeId, branchAngle) ||
                CorridorAlreadyExists(nodes, segments, startNodeId, branchAngle))
            {
                continue;
            }

            int previousNodeId = startNodeId;
            Vector3 position = origin;
            Vector3 direction = DirectionFromAngle(branchAngle);
            int segmentCount = rng.RandiRange(2, 3);

            for (int segmentIndex = 0; segmentIndex < segmentCount; segmentIndex++)
            {
                float length = LocalBranchLength + rng.RandfRange(-6f, 6f);
                Vector3 nextPosition = position + direction * length;
                if (!TryAddLocalSegment(
                    nodes,
                    segments,
                    ref previousNodeId,
                    ref position,
                    nextPosition,
                    districtId,
                    halfSize,
                    sampleTerrainHeight,
                    waterLevel))
                {
                    break;
                }

                if (segmentIndex == 0)
                {
                    float subAngle = BranchDirectionPlanner.BuildSubBranchAngle(
                        Mathf.Atan2(direction.Z, direction.X),
                        branchSeed ^ previousNodeId);
                    if (!CreatesAcuteJunction(nodes, segments, previousNodeId, subAngle) &&
                        !CorridorAlreadyExists(nodes, segments, previousNodeId, subAngle))
                    {
                        int subPreviousNodeId = previousNodeId;
                        Vector3 subPosition = position;
                        Vector3 subDirection = DirectionFromAngle(subAngle);
                        Vector3 subNextPosition = subPosition + subDirection * (LocalBranchLength * 0.8f);
                        TryAddLocalSegment(
                            nodes,
                            segments,
                            ref subPreviousNodeId,
                            ref subPosition,
                            subNextPosition,
                            districtId,
                            halfSize,
                            sampleTerrainHeight,
                            waterLevel);
                    }
                }

                float continuingAngle = BranchDirectionPlanner.BuildSubBranchAngle(
                    Mathf.Atan2(direction.Z, direction.X),
                    branchSeed ^ previousNodeId ^ segmentIndex);
                direction = DirectionFromAngle(continuingAngle);
            }
        }
    }

    private static bool TryAddLocalSegment(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        ref int previousNodeId,
        ref Vector3 position,
        Vector3 nextPosition,
        int districtId,
        float halfSize,
        Func<float, float, float> sampleTerrainHeight,
        float waterLevel)
    {
        if (Mathf.Abs(nextPosition.X) > halfSize * 0.95f ||
            Mathf.Abs(nextPosition.Z) > halfSize * 0.95f)
        {
            return false;
        }

        if (ViolatesIntersectionSpacing(nodes, segments, previousNodeId, nextPosition))
        {
            return false;
        }

        if (WouldConflictWithExistingRoad(
            nodes,
            segments,
            previousNodeId,
            nextPosition,
            isArterial: false))
        {
            return false;
        }

        float height = sampleTerrainHeight(nextPosition.X, nextPosition.Z);
        if (height < waterLevel)
        {
            return false;
        }

        nextPosition.Y = height;
        int nodeId = nodes.Count;
        nodes.Add(new RoadNode
        {
            Id = nodeId,
            Position = nextPosition,
            IsArterial = false,
            IsDistrictCentre = false,
            DistrictId = districtId,
        });

        segments.Add(new RoadSegment
        {
            FromNodeId = previousNodeId,
            ToNodeId = nodeId,
            IsArterial = false,
            Class = RoadClass.Small,
        });

        previousNodeId = nodeId;
        position = nextPosition;
        return true;
    }

    private static Vector3 DirectionFromAngle(float angle)
    {
        return new Vector3(Mathf.Cos(angle), 0f, Mathf.Sin(angle));
    }

    private static int FindNodeId(List<RoadNode> nodes, Vector3 position)
    {
        for (int i = 0; i < nodes.Count; i++)
        {
            if (nodes[i].Position.DistanceSquaredTo(position) < 0.0001f)
            {
                return nodes[i].Id;
            }
        }

        return -1;
    }

    private static int ResolveDistrictId(RoadNode node, List<District> districts)
    {
        if (node.DistrictId >= 0 && node.DistrictId < districts.Count)
        {
            return node.DistrictId;
        }

        int bestId = 0;
        float bestDistance = float.MaxValue;
        for (int i = 0; i < districts.Count; i++)
        {
            float distance = node.Position.DistanceSquaredTo(districts[i].Position);
            if (distance < bestDistance)
            {
                bestDistance = distance;
                bestId = i;
            }
        }

        return bestId;
    }

    private static Dictionary<int, List<int>> BuildSegmentAdjacency(List<RoadSegment> segments)
    {
        var adjacency = new Dictionary<int, List<int>>();
        for (int i = 0; i < segments.Count; i++)
        {
            RoadSegment segment = segments[i];
            if (!adjacency.TryGetValue(segment.FromNodeId, out List<int>? fromList))
            {
                fromList = new List<int>();
                adjacency[segment.FromNodeId] = fromList;
            }

            if (!adjacency.TryGetValue(segment.ToNodeId, out List<int>? toList))
            {
                toList = new List<int>();
                adjacency[segment.ToNodeId] = toList;
            }

            fromList.Add(i);
            toList.Add(i);
        }

        return adjacency;
    }

    private static List<float> GetArterialHeadings(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Dictionary<int, List<int>> adjacency,
        int nodeId)
    {
        var headings = new List<float>();
        if (!adjacency.TryGetValue(nodeId, out List<int>? connectedSegments))
        {
            return headings;
        }

        foreach (int segmentIndex in connectedSegments)
        {
            RoadSegment segment = segments[segmentIndex];
            if (!segment.IsArterial)
            {
                continue;
            }

            int otherId = segment.FromNodeId == nodeId ? segment.ToNodeId : segment.FromNodeId;
            Vector3 direction = nodes[otherId].Position - nodes[nodeId].Position;
            direction.Y = 0f;
            if (direction.LengthSquared() < 0.01f)
            {
                continue;
            }

            headings.Add(Mathf.Atan2(direction.Z, direction.X));
        }

        return headings;
    }

    private static bool CorridorAlreadyExists(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int originNodeId,
        float candidateAngle)
    {
        foreach (RoadSegment segment in segments)
        {
            if (segment.FromNodeId != originNodeId && segment.ToNodeId != originNodeId)
            {
                continue;
            }

            int otherId = segment.FromNodeId == originNodeId ? segment.ToNodeId : segment.FromNodeId;
            Vector3 direction = nodes[otherId].Position - nodes[originNodeId].Position;
            float existingAngle = Mathf.Atan2(direction.Z, direction.X);
            if (MathF.Abs(BranchDirectionPlanner.SmallestAngleDelta(existingAngle, candidateAngle)) < 0.30f)
            {
                return true;
            }
        }

        return false;
    }

    private static bool CreatesAcuteJunction(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int originNodeId,
        float candidateAngle)
    {
        foreach (RoadSegment segment in segments)
        {
            if (segment.FromNodeId != originNodeId && segment.ToNodeId != originNodeId)
            {
                continue;
            }

            int otherId = segment.FromNodeId == originNodeId ? segment.ToNodeId : segment.FromNodeId;
            Vector3 direction = nodes[otherId].Position - nodes[originNodeId].Position;
            float existingAngle = Mathf.Atan2(direction.Z, direction.X);
            float delta = MathF.Abs(BranchDirectionPlanner.SmallestAngleDelta(existingAngle, candidateAngle));
            if (delta < Mathf.DegToRad(35f))
            {
                return true;
            }
        }

        return false;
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
                if (WouldConflictWithExistingRoad(
                    nodes,
                    segments,
                    leafId,
                    nodes[bestTarget].Position,
                    isArterial: false))
                {
                    continue;
                }

                if (ViolatesIntersectionSpacing(
                    nodes,
                    segments,
                    leafId,
                    nodes[bestTarget].Position,
                    existingTargetNodeId: bestTarget))
                {
                    continue;
                }

                segments.Add(new RoadSegment
                {
                    FromNodeId = leafId,
                    ToNodeId = bestTarget,
                    IsArterial = false,
                    Class = RoadClass.Small,
                });
                snapped.Add(leafId);
            }
        }
    }

    private static bool WouldConflictWithExistingRoad(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int fromNodeId,
        Vector3 candidateEnd,
        bool isArterial)
    {
        Vector3 candidateStart = nodes[fromNodeId].Position;
        float candidateWidth = SurfaceWidth(isArterial);
        var candidateStart2 = new RoadProximityValidator.Point2(candidateStart.X, candidateStart.Z);
        var candidateEnd2 = new RoadProximityValidator.Point2(candidateEnd.X, candidateEnd.Z);

        foreach (RoadSegment segment in segments)
        {
            Vector3 existingStart = nodes[segment.FromNodeId].Position;
            Vector3 existingEnd = nodes[segment.ToNodeId].Position;
            if (SharesSameRoad(candidateStart, candidateEnd, existingStart, existingEnd))
            {
                continue;
            }

            bool conflict = RoadProximityValidator.HasParallelConflict(
                candidateStart2,
                candidateEnd2,
                candidateWidth,
                new RoadProximityValidator.Point2(existingStart.X, existingStart.Z),
                new RoadProximityValidator.Point2(existingEnd.X, existingEnd.Z),
                SurfaceWidth(segment.IsArterial),
                ParallelRoadEndpointExclusionDistance,
                ParallelRoadSpacingBuffer,
                ParallelRoadAngleThreshold);
            if (conflict)
            {
                return true;
            }
        }

        return false;
    }

    private static bool ViolatesIntersectionSpacing(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        int fromNodeId,
        Vector3 candidateEnd,
        int? existingTargetNodeId = null)
    {
        Dictionary<int, int> degreeMap = BuildDegreeMap(segments);
        Vector3 candidateStart = nodes[fromNodeId].Position;
        var candidateStart2 = new IntersectionSpacingValidator.Point2(candidateStart.X, candidateStart.Z);
        var candidateEnd2 = new IntersectionSpacingValidator.Point2(candidateEnd.X, candidateEnd.Z);

        if (WouldBecomeIntersection(nodes[fromNodeId], degreeMap.GetValueOrDefault(fromNodeId) + 1) &&
            IsTooCloseToExistingIntersection(nodes, degreeMap, candidateStart2, fromNodeId, existingTargetNodeId))
        {
            return true;
        }

        if (existingTargetNodeId.HasValue &&
            WouldBecomeIntersection(nodes[existingTargetNodeId.Value], degreeMap.GetValueOrDefault(existingTargetNodeId.Value) + 1) &&
            IsTooCloseToExistingIntersection(nodes, degreeMap, candidateEnd2, fromNodeId, existingTargetNodeId))
        {
            return true;
        }

        for (int nodeId = 0; nodeId < nodes.Count; nodeId++)
        {
            if (nodeId == fromNodeId || nodeId == existingTargetNodeId)
            {
                continue;
            }

            if (!IsExistingIntersection(nodes[nodeId], degreeMap.GetValueOrDefault(nodeId)))
            {
                continue;
            }

            bool encroaches = IntersectionSpacingValidator.SegmentEncroachesOnIntersection(
                candidateStart2,
                candidateEnd2,
                new IntersectionSpacingValidator.Point2(nodes[nodeId].Position.X, nodes[nodeId].Position.Z),
                MinimumIntersectionSpacing,
                IntersectionApproachIgnoreDistance);
            if (encroaches)
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsTooCloseToExistingIntersection(
        List<RoadNode> nodes,
        Dictionary<int, int> degreeMap,
        IntersectionSpacingValidator.Point2 candidatePoint,
        int ignoreNodeIdA,
        int? ignoreNodeIdB)
    {
        for (int nodeId = 0; nodeId < nodes.Count; nodeId++)
        {
            if (nodeId == ignoreNodeIdA || nodeId == ignoreNodeIdB)
            {
                continue;
            }

            if (!IsExistingIntersection(nodes[nodeId], degreeMap.GetValueOrDefault(nodeId)))
            {
                continue;
            }

            bool tooClose = IntersectionSpacingValidator.IsTooClose(
                candidatePoint,
                new IntersectionSpacingValidator.Point2(nodes[nodeId].Position.X, nodes[nodeId].Position.Z),
                MinimumIntersectionSpacing);
            if (tooClose)
            {
                return true;
            }
        }

        return false;
    }

    private static bool WouldBecomeIntersection(RoadNode node, int newDegree)
    {
        return node.IsDistrictCentre || newDegree >= 3;
    }

    private static bool IsExistingIntersection(RoadNode node, int degree)
    {
        return node.IsDistrictCentre || degree >= 3;
    }

    private static bool SharesSameRoad(Vector3 candidateStart, Vector3 candidateEnd, Vector3 existingStart, Vector3 existingEnd)
    {
        return (candidateStart.DistanceSquaredTo(existingStart) < 0.0001f &&
                candidateEnd.DistanceSquaredTo(existingEnd) < 0.0001f) ||
               (candidateStart.DistanceSquaredTo(existingEnd) < 0.0001f &&
                candidateEnd.DistanceSquaredTo(existingStart) < 0.0001f);
    }

    private static void PlanarizeRoadNetwork(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Func<float, float, float> sampleTerrainHeight)
    {
        var phaseTimer = Stopwatch.StartNew();
        var topologyNodes = new List<OrganicRoadTopology.TopologyNode>(nodes.Count);
        foreach (RoadNode node in nodes)
        {
            topologyNodes.Add(new OrganicRoadTopology.TopologyNode(node.Id, node.Position.X, node.Position.Z));
        }

        var topologySegments = new List<OrganicRoadTopology.TopologySegment>(segments.Count);
        foreach (RoadSegment segment in segments)
        {
            topologySegments.Add(new OrganicRoadTopology.TopologySegment(
                segment.FromNodeId,
                segment.ToNodeId,
                segment.IsArterial));
        }

        OrganicRoadTopology.PlanarizedNetwork planarized = OrganicRoadTopology.Planarize(
            topologyNodes,
            topologySegments,
            snapTolerance: 1.0f);
        GD.Print($"[topology] planarize nodes={planarized.Nodes.Count} segments={planarized.Segments.Count} elapsed_ms={phaseTimer.ElapsedMilliseconds}");
        planarized = OrganicRoadTopology.EnforceMinimumIntersectionSpacing(
            planarized,
            minimumSpacing: MinimumIntersectionSpacing);
        GD.Print($"[topology] spacing nodes={planarized.Nodes.Count} segments={planarized.Segments.Count} elapsed_ms={phaseTimer.ElapsedMilliseconds}");
        planarized = OrganicRoadTopology.CleanupResolvedTopology(
            planarized,
            minimumLeafSegmentLength: MinimumResolvedLeafSegmentLength,
            maximumIntersectionDegree: MaximumResolvedIntersectionDegree);
        GD.Print($"[topology] cleanup nodes={planarized.Nodes.Count} segments={planarized.Segments.Count} elapsed_ms={phaseTimer.ElapsedMilliseconds}");

        var originalNodes = new Dictionary<int, RoadNode>();
        foreach (RoadNode node in nodes)
        {
            originalNodes[node.Id] = node;
        }

        var remappedNodeIds = planarized.Nodes
            .OrderBy(node => node.Id)
            .Select((node, index) => new { node.Id, NewId = index })
            .ToDictionary(pair => pair.Id, pair => pair.NewId);

        var rebuiltNodes = new List<RoadNode>(planarized.Nodes.Count);
        foreach (OrganicRoadTopology.TopologyNode node in planarized.Nodes.OrderBy(node => node.Id))
        {
            float y = sampleTerrainHeight(node.X, node.Z);
            RoadNode rebuilt = originalNodes.TryGetValue(node.Id, out RoadNode existing)
                ? existing
                : new RoadNode
                {
                    Id = node.Id,
                    IsDistrictCentre = false,
                    DistrictId = -1,
                };

            rebuilt.Id = remappedNodeIds[node.Id];
            rebuilt.Position = new Vector3(node.X, y, node.Z);
            rebuiltNodes.Add(rebuilt);
        }

        var arterialNodeIds = new HashSet<int>();
        foreach (OrganicRoadTopology.TopologySegment segment in planarized.Segments)
        {
            if (!segment.IsArterial)
            {
                continue;
            }

            arterialNodeIds.Add(remappedNodeIds[segment.FromId]);
            arterialNodeIds.Add(remappedNodeIds[segment.ToId]);
        }

        for (int i = 0; i < rebuiltNodes.Count; i++)
        {
            RoadNode node = rebuiltNodes[i];
            node.IsArterial = arterialNodeIds.Contains(node.Id) || node.IsDistrictCentre;
            rebuiltNodes[i] = node;
        }

        nodes.Clear();
        nodes.AddRange(rebuiltNodes.OrderBy(node => node.Id));

        segments.Clear();
        foreach (OrganicRoadTopology.TopologySegment segment in planarized.Segments)
        {
            segments.Add(new RoadSegment
            {
                FromNodeId = remappedNodeIds[segment.FromId],
                ToNodeId = remappedNodeIds[segment.ToId],
                IsArterial = segment.IsArterial,
                Class = ResolveRoadClass(segment.IsArterial),
            });
        }
    }

    private static void SmoothRoadChains(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Func<float, float, float> sampleTerrainHeight)
    {
        var smoothingNodes = nodes
            .OrderBy(node => node.Id)
            .Select(node => new RoadSmoothing.Point2(node.Position.X, node.Position.Z))
            .ToList();
        var smoothingSegments = segments
            .Select(segment => new RoadSmoothing.Segment(segment.FromNodeId, segment.ToNodeId))
            .ToList();

        Dictionary<int, int> degreeMap = BuildDegreeMap(segments);
        foreach (List<int> chain in RoadSmoothing.ExtractDegreeTwoChains(smoothingNodes, smoothingSegments))
        {
            List<RoadSmoothing.Point2> chainPoints = chain
                .Select(nodeId => smoothingNodes[nodeId])
                .ToList();
            List<RoadSmoothing.Point2> smoothed = RoadSmoothing.SmoothChain(chainPoints);

            for (int i = 1; i < chain.Count - 1; i++)
            {
                int nodeId = chain[i];
                if (!degreeMap.TryGetValue(nodeId, out int degree) || degree != 2)
                {
                    continue;
                }

                RoadNode node = nodes[nodeId];
                RoadSmoothing.Point2 point = smoothed[i];
                float y = sampleTerrainHeight(point.X, point.Y);
                node.Position = new Vector3(point.X, y, point.Y);
                nodes[nodeId] = node;
                smoothingNodes[nodeId] = point;
            }
        }
    }

    private static Dictionary<int, int> BuildDegreeMap(List<RoadSegment> segments)
    {
        var degreeMap = new Dictionary<int, int>();
        foreach (RoadSegment segment in segments)
        {
            degreeMap[segment.FromNodeId] = degreeMap.GetValueOrDefault(segment.FromNodeId) + 1;
            degreeMap[segment.ToNodeId] = degreeMap.GetValueOrDefault(segment.ToNodeId) + 1;
        }

        return degreeMap;
    }

    private static List<List<Vector3>> BuildSegmentProfiles(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Func<float, float, float> sampleTerrainHeight)
    {
        var profiles = new List<List<Vector3>>(segments.Count);

        foreach (RoadSegment segment in segments)
        {
            Vector3 start = nodes[segment.FromNodeId].Position;
            Vector3 end = nodes[segment.ToNodeId].Position;
            float width = SurfaceWidth(segment.Class);
            List<RoadSurfacePath.Point3> profile = RoadSurfacePath.BuildProfile(
                start.X,
                start.Z,
                start.Y,
                end.X,
                end.Z,
                end.Y,
                RoadRenderStepLength,
                SceneElevations.RoadSurfaceClearance,
                sampleTerrainHeight,
                lateralSampleHalfWidth: width * 0.5f);

            profiles.Add(profile
                .Select(point => new Vector3(point.X, point.Y, point.Z))
                .ToList());
        }

        return profiles;
    }

    private static void RaiseNodesForSurfaceClearance(
        List<RoadNode> nodes,
        List<RoadSegment> segments,
        Func<float, float, float> sampleTerrainHeight)
    {
        var requiredHeights = new float[nodes.Count];
        for (int i = 0; i < nodes.Count; i++)
        {
            requiredHeights[i] = nodes[i].Position.Y;
        }

        foreach (RoadSegment segment in segments)
        {
            Vector3 start = nodes[segment.FromNodeId].Position;
            Vector3 end = nodes[segment.ToNodeId].Position;
            float dx = end.X - start.X;
            float dz = end.Z - start.Z;
            float length = MathF.Sqrt(dx * dx + dz * dz);
            if (length <= 0.0001f)
            {
                continue;
            }

            float invLength = 1f / length;
            float perpX = -dz * invLength;
            float perpZ = dx * invLength;
            float halfWidth = SurfaceWidth(segment.IsArterial) * 0.5f;

            requiredHeights[segment.FromNodeId] = MathF.Max(
                requiredHeights[segment.FromNodeId],
                SampleRequiredTerrainHeight(start.X, start.Z, perpX, perpZ, halfWidth, sampleTerrainHeight) +
                SceneElevations.RoadSurfaceClearance);
            requiredHeights[segment.ToNodeId] = MathF.Max(
                requiredHeights[segment.ToNodeId],
                SampleRequiredTerrainHeight(end.X, end.Z, perpX, perpZ, halfWidth, sampleTerrainHeight) +
                SceneElevations.RoadSurfaceClearance);
        }

        for (int i = 0; i < nodes.Count; i++)
        {
            RoadNode node = nodes[i];
            node.Position = new Vector3(
                node.Position.X,
                MathF.Max(node.Position.Y, requiredHeights[i]),
                node.Position.Z);
            nodes[i] = node;
        }
    }

    private static float SampleRequiredTerrainHeight(
        float x,
        float z,
        float perpX,
        float perpZ,
        float lateralSampleHalfWidth,
        Func<float, float, float> sampleTerrainHeight)
    {
        float maxHeight = sampleTerrainHeight(x, z);
        if (lateralSampleHalfWidth <= 0.001f)
        {
            return maxHeight;
        }

        const int lateralSamples = 5;
        for (int i = 0; i < lateralSamples; i++)
        {
            float t = lateralSamples == 1 ? 0.5f : (float)i / (lateralSamples - 1);
            float offset = -lateralSampleHalfWidth + (lateralSampleHalfWidth * 2f) * t;
            maxHeight = MathF.Max(
                maxHeight,
                sampleTerrainHeight(
                    x + perpX * offset,
                    z + perpZ * offset));
        }

        return maxHeight;
    }

    private static Node3D RenderRoadMeshes(
        List<RoadSegment> segments,
        List<List<Vector3>> segmentProfiles)
    {
        var root = new Node3D { Name = "Roads" };
        var arterialSurfaceMaterial = NeonMaterials.RoadSurface();
        var localSurfaceMaterial = NeonMaterials.LocalRoadSurface();
        var lineMaterial = NeonMaterials.RoadLaneLine();
        var centreLineMaterial = NeonMaterials.RoadCentreLine();
        var arterialSurfaceTool = new SurfaceTool();
        arterialSurfaceTool.Begin(Mesh.PrimitiveType.Triangles);
        var localSurfaceTool = new SurfaceTool();
        localSurfaceTool.Begin(Mesh.PrimitiveType.Triangles);
        var lineTool = new SurfaceTool();
        lineTool.Begin(Mesh.PrimitiveType.Triangles);
        var centreLineTool = new SurfaceTool();
        centreLineTool.Begin(Mesh.PrimitiveType.Triangles);

        for (int segmentIndex = 0; segmentIndex < segments.Count; segmentIndex++)
        {
            RoadSegment segment = segments[segmentIndex];
            float width = SurfaceWidth(segment.Class);
            List<Vector3> profile = segmentProfiles[segmentIndex];
            if (profile.Count < 2)
            {
                continue;
            }

            for (int profileIndex = 0; profileIndex < profile.Count - 1; profileIndex++)
            {
                Vector3 profileStart = new(profile[profileIndex].X, profile[profileIndex].Y, profile[profileIndex].Z);
                Vector3 profileEnd = new(profile[profileIndex + 1].X, profile[profileIndex + 1].Y, profile[profileIndex + 1].Z);
                Vector3 direction = profileEnd - profileStart;
                direction.Y = 0f;
                if (direction.LengthSquared() < 0.01f)
                {
                    continue;
                }

                direction = direction.Normalized();
                Vector3 perpendicular = new Vector3(-direction.Z, 0f, direction.X);
                SurfaceTool surfaceTool = segment.IsArterial ? arterialSurfaceTool : localSurfaceTool;
                AddLaneQuad(
                    surfaceTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    0f,
                    width,
                    profileStart.Y,
                    profileEnd.Y);

                if (segment.Class == RoadClass.Small)
                {
                    AddLaneQuad(
                        centreLineTool,
                        profileStart,
                    profileEnd,
                    perpendicular,
                    0f,
                    0.22f,
                    profileStart.Y + 0.04f,
                    profileEnd.Y + 0.04f);
                    continue;
                }

                AddLaneQuad(
                    centreLineTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    0f,
                    0.62f,
                    profileStart.Y + 0.045f,
                    profileEnd.Y + 0.045f);
                AddLaneQuad(
                    centreLineTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    -0.34f,
                    0.1f,
                    profileStart.Y + 0.05f,
                    profileEnd.Y + 0.05f);
                AddLaneQuad(
                    centreLineTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    0.34f,
                    0.1f,
                    profileStart.Y + 0.05f,
                    profileEnd.Y + 0.05f);

                AddDashedLaneQuad(
                    lineTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    -1.15f,
                    0.16f,
                    profileStart.Y + 0.035f,
                    profileEnd.Y + 0.035f,
                    dashLength: 1.45f,
                    gapLength: 0.9f);
                AddDashedLaneQuad(
                    lineTool,
                    profileStart,
                    profileEnd,
                    perpendicular,
                    1.15f,
                    0.16f,
                    profileStart.Y + 0.035f,
                    profileEnd.Y + 0.035f,
                    dashLength: 1.45f,
                    gapLength: 0.9f);
            }
        }

        arterialSurfaceTool.SetMaterial(arterialSurfaceMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "ArterialRoadSurface",
            Mesh = arterialSurfaceTool.Commit(),
            MaterialOverride = arterialSurfaceMaterial,
        });

        localSurfaceTool.SetMaterial(localSurfaceMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "LocalRoadSurface",
            Mesh = localSurfaceTool.Commit(),
            MaterialOverride = localSurfaceMaterial,
        });

        lineTool.SetMaterial(lineMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "RoadMarkings",
            Mesh = lineTool.Commit(),
            MaterialOverride = lineMaterial,
        });

        centreLineTool.SetMaterial(centreLineMaterial);
        root.AddChild(new MeshInstance3D
        {
            Name = "RoadCentreMarkings",
            Mesh = centreLineTool.Commit(),
            MaterialOverride = centreLineMaterial,
        });

        return root;
    }

    private static void AddDashedLaneQuad(
        SurfaceTool tool,
        Vector3 start,
        Vector3 end,
        Vector3 perpendicular,
        float lateralOffset,
        float width,
        float h0,
        float h1,
        float dashLength,
        float gapLength)
    {
        Vector3 segment = end - start;
        float length = segment.Length();
        if (length < 0.01f)
        {
            return;
        }

        Vector3 direction = segment / length;
        float cycleLength = Mathf.Max(0.01f, dashLength + gapLength);
        for (float distance = 0f; distance < length; distance += cycleLength)
        {
            float dashStart = distance;
            float dashEnd = Mathf.Min(length, distance + dashLength);
            if (dashEnd - dashStart <= 0.01f)
            {
                continue;
            }

            float startT = dashStart / length;
            float endT = dashEnd / length;
            Vector3 dashStartPos = start + direction * dashStart;
            Vector3 dashEndPos = start + direction * dashEnd;
            float dashH0 = Mathf.Lerp(h0, h1, startT);
            float dashH1 = Mathf.Lerp(h0, h1, endT);
            AddLaneQuad(tool, dashStartPos, dashEndPos, perpendicular, lateralOffset, width, dashH0, dashH1);
        }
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
