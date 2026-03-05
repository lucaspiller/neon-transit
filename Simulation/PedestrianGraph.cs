using Godot;
using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum PedestrianNodeKind
{
    Sidewalk,
    BuildingAccess,
}

public enum PedestrianEdgeKind
{
    Sidewalk,
    Crossing,
    BuildingAccess,
}

public class PedestrianGraph
{
    public struct Node
    {
        public int Id;
        public Vector3 Position;
        public PedestrianNodeKind Kind;
    }

    public struct Edge
    {
        public int Id;
        public int FromNodeId;
        public int ToNodeId;
        public float Length;
        public PedestrianEdgeKind Kind;
    }

    public List<Node> Nodes { get; } = new();
    public List<Edge> Edges { get; } = new();

    private readonly Dictionary<int, List<int>> _adjacency = new();

    public int AddNode(Node node)
    {
        Nodes.Add(node);
        _adjacency[node.Id] = new List<int>();
        return node.Id;
    }

    public int AddEdge(Edge edge)
    {
        Edges.Add(edge);
        if (_adjacency.TryGetValue(edge.FromNodeId, out List<int>? list))
        {
            list.Add(edge.Id);
        }

        return edge.Id;
    }

    public List<int> GetOutgoingEdges(int nodeId)
    {
        return _adjacency.TryGetValue(nodeId, out List<int>? list) ? list : new List<int>();
    }

    public int NearestNode(Vector3 worldPos, Func<Node, bool>? predicate = null)
    {
        int bestId = -1;
        float bestDistance = float.MaxValue;

        for (int i = 0; i < Nodes.Count; i++)
        {
            Node node = Nodes[i];
            if (predicate != null && !predicate(node))
            {
                continue;
            }

            float distance = node.Position.DistanceSquaredTo(worldPos);
            if (distance < bestDistance)
            {
                bestDistance = distance;
                bestId = node.Id;
            }
        }

        return bestId;
    }
}
