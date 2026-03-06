using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianGraphBuilder
{
    private const float SidewalkLateralOffset = 0.95f;
    private const float SidewalkNodeSpacing = 8.0f;

    private sealed class ApproachCrossing
    {
        public int? FirstSidewalkNodeId { get; set; }
        public int? SecondSidewalkNodeId { get; set; }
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

            BuildSidewalkLine(graph, intersectionSidewalkNodes, edge, 1.0f);
            BuildSidewalkLine(graph, intersectionSidewalkNodes, edge, -1.0f);
        }

        BuildIntersectionCrossings(graph, roadGraph, intersectionSidewalkNodes);
        AttachBuildings(graph, buildings);

        return graph;
    }

    private static void BuildSidewalkLine(
        PedestrianGraph graph,
        Dictionary<(int nodeId, int a, int b), ApproachCrossing> intersectionSidewalkNodes,
        RoadGraph.Edge edge,
        float sideSign)
    {
        float roadHalfWidth = edge.RenderWidth > 0.0f ? edge.RenderWidth * 0.5f : 1.75f;
        Vector3 offset = edge.Perpendicular * (roadHalfWidth + SidewalkLateralOffset) * sideSign;
        Vector3 start = edge.Start + offset + Vector3.Up * SceneElevations.SidewalkBaseClearance;
        Vector3 end = edge.End + offset + Vector3.Up * SceneElevations.SidewalkBaseClearance;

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
