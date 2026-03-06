using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianGraphBuilder
{
    private const float RoadHalfWidth = 1.75f;
    private const float SidewalkLateralOffset = 0.95f;
    private const float SidewalkNodeSpacing = 8.0f;

    public static PedestrianGraph Build(RoadGraph roadGraph, BuildingRegistry buildings)
    {
        var graph = new PedestrianGraph();
        var intersectionSidewalkNodes = new Dictionary<int, List<int>>();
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
        Dictionary<int, List<int>> intersectionSidewalkNodes,
        RoadGraph.Edge edge,
        float sideSign)
    {
        Vector3 offset = edge.Perpendicular * (RoadHalfWidth + SidewalkLateralOffset) * sideSign;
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

        AddIntersectionNode(intersectionSidewalkNodes, edge.FromNodeId, nodeIds[0]);
        AddIntersectionNode(intersectionSidewalkNodes, edge.ToNodeId, nodeIds[^1]);

        for (int i = 0; i < nodeIds.Count - 1; i++)
        {
            AddBidirectionalEdge(graph, nodeIds[i], nodeIds[i + 1], PedestrianEdgeKind.Sidewalk);
        }
    }

    private static void BuildIntersectionCrossings(
        PedestrianGraph graph,
        RoadGraph roadGraph,
        Dictionary<int, List<int>> intersectionSidewalkNodes)
    {
        foreach ((int roadNodeId, List<int> sidewalkNodes) in intersectionSidewalkNodes)
        {
            var unique = new List<int>();
            var seen = new HashSet<int>();
            foreach (int nodeId in sidewalkNodes)
            {
                if (seen.Add(nodeId))
                {
                    unique.Add(nodeId);
                }
            }

            for (int i = 0; i < unique.Count; i++)
            {
                for (int j = i + 1; j < unique.Count; j++)
                {
                    Vector3 a = graph.Nodes[unique[i]].Position;
                    Vector3 b = graph.Nodes[unique[j]].Position;
                    if (a.DistanceSquaredTo(b) < 0.01f)
                    {
                        continue;
                    }

                    AddBidirectionalEdge(graph, unique[i], unique[j], PedestrianEdgeKind.Crossing);
                }
            }
        }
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
        Dictionary<int, List<int>> intersectionSidewalkNodes,
        int roadNodeId,
        int pedestrianNodeId)
    {
        if (!intersectionSidewalkNodes.TryGetValue(roadNodeId, out List<int>? list))
        {
            list = new List<int>();
            intersectionSidewalkNodes[roadNodeId] = list;
        }

        list.Add(pedestrianNodeId);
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
