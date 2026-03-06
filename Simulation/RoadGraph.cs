using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

/// <summary>
/// Represents a road network as a directed graph.
/// Nodes are intersection points. Edges are road segments with lane data.
/// </summary>
public class RoadGraph
{
    public enum RoadClass
    {
        Small,
        Medium,
    }

    public struct Node
    {
        public int Id;
        public Vector3 Position;
        /// <summary>True if this intersection has traffic lights.</summary>
        public bool HasTrafficLight;
        /// <summary>True if this is an arterial intersection (row/col 0 or last).</summary>
        public bool IsArterial;
        /// <summary>True if this node has unsignalised cross traffic that should trigger caution.</summary>
        public bool HasCrossTrafficConflict;
    }

    public struct Edge
    {
        public int Id;
        public int FromNodeId;
        public int ToNodeId;
        public RoadClass Class;
        /// <summary>Lanes in the direction From→To.</summary>
        public int LanesForward;
        /// <summary>Lanes in the road's travel direction family.</summary>
        public int LanesPerDirection;
        public bool OvertakingAllowed;
        /// <summary>World-space length of this segment.</summary>
        public float Length;
        public float RenderWidth;
        /// <summary>Speed limit in world units per second.</summary>
        public float SpeedLimit;
        /// <summary>Start position in world space.</summary>
        public Vector3 Start;
        /// <summary>End position in world space.</summary>
        public Vector3 End;
        /// <summary>Normalised direction vector (From→To) on XZ.</summary>
        public Vector3 Direction;
        /// <summary>Perpendicular vector (left of direction on XZ).</summary>
        public Vector3 Perpendicular;
    }

    public List<Node> Nodes { get; } = new();
    public List<Edge> Edges { get; } = new();

    private readonly Dictionary<int, List<int>> _adjacency = new();

    public void AddNode(Node node)
    {
        Nodes.Add(node);
        _adjacency[node.Id] = new List<int>();
    }

    public void AddEdge(Edge edge)
    {
        Edges.Add(edge);
        if (_adjacency.TryGetValue(edge.FromNodeId, out var list))
        {
            list.Add(edge.Id);
        }
    }

    public List<int> GetOutgoingEdges(int nodeId)
    {
        return _adjacency.TryGetValue(nodeId, out var list) ? list : new List<int>();
    }

    public bool RequiresApproachCaution(int nodeId)
    {
        if ((uint)nodeId >= Nodes.Count)
        {
            return false;
        }

        Node node = Nodes[nodeId];
        return node.HasTrafficLight || node.HasCrossTrafficConflict;
    }

    /// <summary>Find the graph node nearest to a world position.</summary>
    public int NearestNode(Vector3 worldPos)
    {
        int best = 0;
        float bestDist = float.MaxValue;
        for (int i = 0; i < Nodes.Count; i++)
        {
            float distance = Nodes[i].Position.DistanceSquaredTo(worldPos);
            if (distance < bestDist)
            {
                bestDist = distance;
                best = Nodes[i].Id;
            }
        }

        return best;
    }
}
