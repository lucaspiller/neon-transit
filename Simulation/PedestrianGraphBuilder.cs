using Godot;
using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianGraphBuilder
{
    private const float SidewalkLateralOffset = 0.95f;
    private const float SidewalkNodeSpacing = 8.0f;
    private const float CornerMergeDistance = 4.1f;
    private const float CrossingSetback = 1.0f;

    private sealed class ApproachCrossing
    {
        public int? FirstSidewalkNodeId { get; set; }
        public int? SecondSidewalkNodeId { get; set; }
    }

    private sealed class JunctionApproach
    {
        public required (int nodeId, int a, int b) Key { get; init; }
        public required ApproachCrossing Crossing { get; init; }
        public required float Angle { get; init; }
    }

    public static PedestrianGraph Build(RoadGraph roadGraph, BuildingRegistry buildings)
    {
        var graph = new PedestrianGraph();
        var intersectionSidewalkNodes = new Dictionary<(int nodeId, int a, int b), ApproachCrossing>();
        var segmentKeys = new HashSet<(int a, int b)>();

        foreach (RoadGraph.Edge edge in roadGraph.Edges)
        {
            int a = Mathf.Min(edge.FromNodeId, edge.ToNodeId);
            int b = Mathf.Max(edge.FromNodeId, edge.ToNodeId);
            if (!segmentKeys.Add((a, b)))
            {
                continue;
            }

            BuildSidewalkLine(graph, roadGraph, intersectionSidewalkNodes, edge, 1.0f);
            BuildSidewalkLine(graph, roadGraph, intersectionSidewalkNodes, edge, -1.0f);
        }

        graph = MergeIntersectionCorners(graph, roadGraph, intersectionSidewalkNodes);
        BuildIntersectionCrossings(graph, roadGraph, intersectionSidewalkNodes);
        AttachBuildings(graph, buildings);

        return graph;
    }

    private static void BuildSidewalkLine(
        PedestrianGraph graph,
        RoadGraph roadGraph,
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes,
        RoadGraph.Edge edge,
        float sideSign)
    {
        float roadHalfWidth = edge.RenderWidth > 0.0f ? edge.RenderWidth * 0.5f : 1.75f;
        Vector3 offset = edge.Perpendicular * (roadHalfWidth + SidewalkLateralOffset) * sideSign;
        float endpointSetback = roadHalfWidth + CrossingSetback;
        Vector3 start = ResolveSidewalkEndpoint(
            roadGraph,
            edge,
            atFromNode: true,
            offset,
            endpointSetback);
        Vector3 end = ResolveSidewalkEndpoint(
            roadGraph,
            edge,
            atFromNode: false,
            offset,
            endpointSetback);

        float length = start.DistanceTo(end);
        int segments = Mathf.Max(1, Mathf.CeilToInt(length / SidewalkNodeSpacing));
        var nodeIds = new List<int>(segments + 1);

        for (int i = 0; i <= segments; i++)
        {
            float t = segments == 0 ? 0.0f : (float)i / segments;
            int nodeId = graph.AddNode(new PedestrianGraph.Node
            {
                Id = graph.Nodes.Count,
                Position = start.Lerp(end, t),
                Kind = PedestrianNodeKind.Sidewalk,
            });
            nodeIds.Add(nodeId);
        }

        AddIntersectionNode(intersectionSidewalkNodes, edge.FromNodeId, edge, nodeIds[0]);
        AddIntersectionNode(intersectionSidewalkNodes, edge.ToNodeId, edge, nodeIds[^1]);

        for (int i = 0; i < nodeIds.Count - 1; i++)
        {
            AddBidirectionalEdge(graph, nodeIds[i], nodeIds[i + 1], PedestrianEdgeKind.Sidewalk);
        }
    }

    private static Vector3 ResolveSidewalkEndpoint(
        RoadGraph roadGraph,
        RoadGraph.Edge edge,
        bool atFromNode,
        Vector3 offset,
        float endpointSetback)
    {
        int nodeId = atFromNode ? edge.FromNodeId : edge.ToNodeId;
        Vector3 basePosition = (atFromNode ? edge.Start : edge.End) + offset;
        if (IsJunction(roadGraph, nodeId))
        {
            Vector3 inward = atFromNode ? edge.Direction : -edge.Direction;
            basePosition += inward * endpointSetback;
        }

        return basePosition + Vector3.Up * SceneElevations.SidewalkBaseClearance;
    }

    private static void BuildIntersectionCrossings(
        PedestrianGraph graph,
        RoadGraph roadGraph,
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes)
    {
        foreach (var entry in intersectionSidewalkNodes)
        {
            int roadNodeId = entry.Key.nodeId;
            ApproachCrossing crossing = entry.Value;
            if (!IsJunction(roadGraph, roadNodeId))
            {
                continue;
            }

            if (!crossing.FirstSidewalkNodeId.HasValue || !crossing.SecondSidewalkNodeId.HasValue)
            {
                continue;
            }

            int first = crossing.FirstSidewalkNodeId.Value;
            int second = crossing.SecondSidewalkNodeId.Value;
            Vector3 a = graph.Nodes[first].Position;
            Vector3 b = graph.Nodes[second].Position;
            if (a.DistanceSquaredTo(b) < 0.01f)
            {
                continue;
            }

            AddBidirectionalEdge(graph, first, second, PedestrianEdgeKind.Crossing);
        }
    }

    private static PedestrianGraph MergeIntersectionCorners(
        PedestrianGraph graph,
        RoadGraph roadGraph,
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes)
    {
        var canonicalNodeIds = new Dictionary<int, int>();
        var canonicalPositions = new Dictionary<int, Vector3>();

        foreach (int roadNodeId in intersectionSidewalkNodes.Keys.Select(key => key.nodeId).Distinct())
        {
            if (!IsJunction(roadGraph, roadNodeId))
            {
                continue;
            }

            Vector3 junctionPosition = roadGraph.Nodes[roadNodeId].Position;
            List<JunctionApproach> approaches = intersectionSidewalkNodes
                .Where(entry =>
                    entry.Key.nodeId == roadNodeId &&
                    entry.Value.FirstSidewalkNodeId.HasValue &&
                    entry.Value.SecondSidewalkNodeId.HasValue)
                .Select(entry =>
                {
                    int otherRoadNodeId = entry.Key.a == roadNodeId ? entry.Key.b : entry.Key.a;
                    Vector3 outward = roadGraph.Nodes[otherRoadNodeId].Position - junctionPosition;
                    return new JunctionApproach
                    {
                        Key = entry.Key,
                        Crossing = entry.Value,
                        Angle = MathF.Atan2(outward.Z, outward.X),
                    };
                })
                .OrderBy(approach => approach.Angle)
                .ToList();

            if (approaches.Count < 2)
            {
                continue;
            }

            var usedEndpoints = approaches.ToDictionary(
                approach => approach.Key,
                _ => new HashSet<int>());

            for (int i = 0; i < approaches.Count; i++)
            {
                JunctionApproach current = approaches[i];
                JunctionApproach next = approaches[(i + 1) % approaches.Count];
                List<int> currentCandidates = GetAvailableEndpoints(current, usedEndpoints[current.Key]);
                List<int> nextCandidates = GetAvailableEndpoints(next, usedEndpoints[next.Key]);
                if (currentCandidates.Count == 0 || nextCandidates.Count == 0)
                {
                    continue;
                }

                int currentEndpointId = -1;
                int nextEndpointId = -1;
                float bestDistanceSquared = float.MaxValue;
                foreach (int currentCandidateId in currentCandidates)
                {
                    foreach (int nextCandidateId in nextCandidates)
                    {
                        float distanceSquared = graph.Nodes[currentCandidateId].Position
                            .DistanceSquaredTo(graph.Nodes[nextCandidateId].Position);
                        if (distanceSquared > CornerMergeDistance * CornerMergeDistance || distanceSquared >= bestDistanceSquared)
                        {
                            continue;
                        }

                        bestDistanceSquared = distanceSquared;
                        currentEndpointId = currentCandidateId;
                        nextEndpointId = nextCandidateId;
                    }
                }

                if (currentEndpointId < 0 || nextEndpointId < 0)
                {
                    continue;
                }

                int canonicalNodeId = Mathf.Min(currentEndpointId, nextEndpointId);
                canonicalNodeIds[currentEndpointId] = canonicalNodeId;
                canonicalNodeIds[nextEndpointId] = canonicalNodeId;
                canonicalPositions[canonicalNodeId] = (graph.Nodes[currentEndpointId].Position + graph.Nodes[nextEndpointId].Position) * 0.5f;
                usedEndpoints[current.Key].Add(currentEndpointId);
                usedEndpoints[next.Key].Add(nextEndpointId);
            }
        }

        if (canonicalNodeIds.Count == 0)
        {
            return graph;
        }

        foreach (PedestrianGraph.Node node in graph.Nodes)
        {
            canonicalNodeIds.TryAdd(node.Id, node.Id);
        }

        var remappedEdges = new List<PedestrianGraph.Edge>(graph.Edges.Count);
        var emittedEdges = new HashSet<(int from, int to, PedestrianEdgeKind kind)>();
        foreach (PedestrianGraph.Edge edge in graph.Edges)
        {
            int fromNodeId = canonicalNodeIds[edge.FromNodeId];
            int toNodeId = canonicalNodeIds[edge.ToNodeId];
            if (fromNodeId == toNodeId || !emittedEdges.Add((fromNodeId, toNodeId, edge.Kind)))
            {
                continue;
            }

            remappedEdges.Add(new PedestrianGraph.Edge
            {
                FromNodeId = fromNodeId,
                ToNodeId = toNodeId,
                Kind = edge.Kind,
            });
        }

        var referencedNodeIds = remappedEdges
            .SelectMany(edge => new[] { edge.FromNodeId, edge.ToNodeId })
            .Distinct()
            .OrderBy(nodeId => nodeId)
            .ToList();

        var compactedNodeIds = new Dictionary<int, int>(referencedNodeIds.Count);
        var remappedGraph = new PedestrianGraph();
        foreach (int oldNodeId in referencedNodeIds)
        {
            Vector3 position = canonicalPositions.TryGetValue(oldNodeId, out Vector3 cornerPosition)
                ? cornerPosition
                : graph.Nodes[oldNodeId].Position;
            int newNodeId = remappedGraph.Nodes.Count;
            compactedNodeIds[oldNodeId] = newNodeId;
            remappedGraph.AddNode(new PedestrianGraph.Node
            {
                Id = newNodeId,
                Position = position,
                Kind = graph.Nodes[oldNodeId].Kind,
            });
        }

        foreach (PedestrianGraph.Edge edge in remappedEdges)
        {
            int fromNodeId = compactedNodeIds[edge.FromNodeId];
            int toNodeId = compactedNodeIds[edge.ToNodeId];
            Vector3 from = remappedGraph.Nodes[fromNodeId].Position;
            Vector3 to = remappedGraph.Nodes[toNodeId].Position;

            remappedGraph.AddEdge(new PedestrianGraph.Edge
            {
                Id = remappedGraph.Edges.Count,
                FromNodeId = fromNodeId,
                ToNodeId = toNodeId,
                Length = from.DistanceTo(to),
                Kind = edge.Kind,
            });
        }

        foreach (ApproachCrossing crossing in intersectionSidewalkNodes.Values)
        {
            if (crossing.FirstSidewalkNodeId.HasValue)
            {
                int canonicalNodeId = canonicalNodeIds[crossing.FirstSidewalkNodeId.Value];
                crossing.FirstSidewalkNodeId = compactedNodeIds[canonicalNodeId];
            }

            if (crossing.SecondSidewalkNodeId.HasValue)
            {
                int canonicalNodeId = canonicalNodeIds[crossing.SecondSidewalkNodeId.Value];
                crossing.SecondSidewalkNodeId = compactedNodeIds[canonicalNodeId];
            }
        }

        return remappedGraph;
    }

    private static List<int> GetAvailableEndpoints(JunctionApproach approach, HashSet<int> usedEndpointIds)
    {
        return new[]
            {
                approach.Crossing.FirstSidewalkNodeId!.Value,
                approach.Crossing.SecondSidewalkNodeId!.Value,
            }
            .Where(nodeId => !usedEndpointIds.Contains(nodeId))
            .ToList();
    }

    private static bool IsJunction(RoadGraph roadGraph, int roadNodeId)
    {
        var connected = new HashSet<int>();
        foreach (RoadGraph.Edge edge in roadGraph.Edges)
        {
            if (edge.FromNodeId == roadNodeId)
            {
                connected.Add(edge.ToNodeId);
            }
            else if (edge.ToNodeId == roadNodeId)
            {
                connected.Add(edge.FromNodeId);
            }
        }

        return connected.Count >= 2;
    }

    private static void AttachBuildings(PedestrianGraph graph, BuildingRegistry buildings)
    {
        for (int i = 0; i < buildings.All.Count; i++)
        {
            BuildingInfo building = buildings.All[i];
            int nearestSidewalkNodeId = graph.NearestNode(
                building.Position,
                node => node.Kind == PedestrianNodeKind.Sidewalk);

            if (nearestSidewalkNodeId < 0)
            {
                continue;
            }

            float dist = building.Position.DistanceTo(graph.Nodes[nearestSidewalkNodeId].Position);
            if (!PedestrianAccessRules.IsWithinBuildingAccessDistance(dist))
            {
                building.PedestrianNodeId = -1;
                buildings.All[i] = building;
                continue;
            }

            int accessNodeId = graph.AddNode(new PedestrianGraph.Node
            {
                Id = graph.Nodes.Count,
                Position = building.Position,
                Kind = PedestrianNodeKind.BuildingAccess,
            });

            AddBidirectionalEdge(graph, accessNodeId, nearestSidewalkNodeId, PedestrianEdgeKind.BuildingAccess);
            building.PedestrianNodeId = accessNodeId;
            buildings.All[i] = building;
        }
    }

    private static void AddIntersectionNode(
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes,
        int roadNodeId,
        RoadGraph.Edge edge,
        int pedestrianNodeId)
    {
        int a = Mathf.Min(edge.FromNodeId, edge.ToNodeId);
        int b = Mathf.Max(edge.FromNodeId, edge.ToNodeId);
        var key = (roadNodeId, a, b);

        if (!intersectionSidewalkNodes.TryGetValue(key, out ApproachCrossing? crossing))
        {
            crossing = new ApproachCrossing();
            intersectionSidewalkNodes[key] = crossing;
        }

        if (!crossing.FirstSidewalkNodeId.HasValue)
        {
            crossing.FirstSidewalkNodeId = pedestrianNodeId;
        }
        else
        {
            crossing.SecondSidewalkNodeId = pedestrianNodeId;
        }
    }

    private static void AddBidirectionalEdge(
        PedestrianGraph graph,
        int fromNodeId,
        int toNodeId,
        PedestrianEdgeKind kind)
    {
        Vector3 from = graph.Nodes[fromNodeId].Position;
        Vector3 to = graph.Nodes[toNodeId].Position;
        float length = from.DistanceTo(to);

        graph.AddEdge(new PedestrianGraph.Edge
        {
            Id = graph.Edges.Count,
            FromNodeId = fromNodeId,
            ToNodeId = toNodeId,
            Length = length,
            Kind = kind,
        });

        graph.AddEdge(new PedestrianGraph.Edge
        {
            Id = graph.Edges.Count,
            FromNodeId = toNodeId,
            ToNodeId = fromNodeId,
            Length = length,
            Kind = kind,
        });
    }
}
