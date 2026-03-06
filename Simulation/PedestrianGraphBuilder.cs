using Godot;
using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianGraphBuilder
{
    private const float SidewalkLateralOffset = 0.95f;
    private const float SidewalkNodeSpacing = 8.0f;
    private const float CrossingSetback = 1.0f;

    private sealed class ApproachCrossing
    {
        public int? FirstEndpointNodeId { get; set; }
        public int? SecondEndpointNodeId { get; set; }
        public int? FirstCornerNodeId { get; set; }
        public int? SecondCornerNodeId { get; set; }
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

        BuildJunctionCornersAndCrossings(graph, roadGraph, intersectionSidewalkNodes);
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

    private static void BuildJunctionCornersAndCrossings(
        PedestrianGraph graph,
        RoadGraph roadGraph,
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes)
    {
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
                    entry.Value.FirstEndpointNodeId.HasValue &&
                    entry.Value.SecondEndpointNodeId.HasValue)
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

            var usedEndpointIds = approaches.ToDictionary(
                approach => approach.Key,
                _ => new HashSet<int>());

            for (int i = 0; i < approaches.Count; i++)
            {
                JunctionApproach current = approaches[i];
                JunctionApproach next = approaches[(i + 1) % approaches.Count];
                if (!TryChooseCornerEndpoints(graph, current, next, usedEndpointIds, out int currentEndpointId, out int nextEndpointId))
                {
                    continue;
                }

                Vector3 cornerPosition = (graph.Nodes[currentEndpointId].Position + graph.Nodes[nextEndpointId].Position) * 0.5f;
                int cornerNodeId = graph.AddNode(new PedestrianGraph.Node
                {
                    Id = graph.Nodes.Count,
                    Position = cornerPosition,
                    Kind = PedestrianNodeKind.Sidewalk,
                });

                AddBidirectionalEdge(graph, currentEndpointId, cornerNodeId, PedestrianEdgeKind.Sidewalk);
                AddBidirectionalEdge(graph, nextEndpointId, cornerNodeId, PedestrianEdgeKind.Sidewalk);

                current.Crossing.SecondCornerNodeId = cornerNodeId;
                next.Crossing.FirstCornerNodeId = cornerNodeId;

                usedEndpointIds[current.Key].Add(currentEndpointId);
                usedEndpointIds[next.Key].Add(nextEndpointId);
            }

            foreach (JunctionApproach approach in approaches)
            {
                if (!approach.Crossing.FirstCornerNodeId.HasValue || !approach.Crossing.SecondCornerNodeId.HasValue)
                {
                    continue;
                }

                int firstCornerId = approach.Crossing.FirstCornerNodeId.Value;
                int secondCornerId = approach.Crossing.SecondCornerNodeId.Value;
                Vector3 first = graph.Nodes[firstCornerId].Position;
                Vector3 second = graph.Nodes[secondCornerId].Position;
                if (first.DistanceSquaredTo(second) < 0.01f)
                {
                    continue;
                }

                AddBidirectionalEdge(graph, firstCornerId, secondCornerId, PedestrianEdgeKind.Crossing);
            }
        }
    }

    private static bool TryChooseCornerEndpoints(
        PedestrianGraph graph,
        JunctionApproach current,
        JunctionApproach next,
        Dictionary<(int nodeId, int a, int b), HashSet<int>> usedEndpointIds,
        out int currentEndpointId,
        out int nextEndpointId)
    {
        List<int> currentCandidates = GetAvailableEndpoints(current, usedEndpointIds[current.Key]);
        List<int> nextCandidates = GetAvailableEndpoints(next, usedEndpointIds[next.Key]);
        currentEndpointId = -1;
        nextEndpointId = -1;
        float bestDistanceSquared = float.MaxValue;
        foreach (int currentCandidateId in currentCandidates)
        {
            foreach (int nextCandidateId in nextCandidates)
            {
                float distanceSquared = graph.Nodes[currentCandidateId].Position
                    .DistanceSquaredTo(graph.Nodes[nextCandidateId].Position);
                if (distanceSquared >= bestDistanceSquared)
                {
                    continue;
                }

                bestDistanceSquared = distanceSquared;
                currentEndpointId = currentCandidateId;
                nextEndpointId = nextCandidateId;
            }
        }

        return currentEndpointId >= 0 && nextEndpointId >= 0;
    }

    private static List<int> GetAvailableEndpoints(JunctionApproach approach, HashSet<int> usedEndpointIds)
    {
        return new[]
        {
            approach.Crossing.FirstEndpointNodeId!.Value,
            approach.Crossing.SecondEndpointNodeId!.Value,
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

        if (!crossing.FirstEndpointNodeId.HasValue)
        {
            crossing.FirstEndpointNodeId = pedestrianNodeId;
        }
        else
        {
            crossing.SecondEndpointNodeId = pedestrianNodeId;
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
