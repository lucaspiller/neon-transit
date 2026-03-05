using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class Pathfinder
{
    /// <summary>
    /// Find the fastest path between two graph nodes.
    /// Returns list of edge IDs, or empty list if no path.
    /// </summary>
    public static List<int> FindPath(
        RoadGraph graph,
        int fromNodeId,
        int toNodeId,
        float[]? congestion = null)
    {
        if (fromNodeId == toNodeId)
        {
            return new List<int>();
        }

        var gScore = new Dictionary<int, float> { [fromNodeId] = 0.0f };
        var fScore = new Dictionary<int, float>();
        var cameFromEdge = new Dictionary<int, int>();
        var cameFromNode = new Dictionary<int, int>();

        var goalPos = graph.Nodes[toNodeId].Position;
        const float maxSpeed = 14.0f;

        float Heuristic(int nodeId)
        {
            return graph.Nodes[nodeId].Position.DistanceTo(goalPos) / maxSpeed;
        }

        fScore[fromNodeId] = Heuristic(fromNodeId);

        var open = new SortedSet<(float score, int node)>(
            Comparer<(float score, int node)>.Create((a, b) =>
            {
                int comparison = a.score.CompareTo(b.score);
                return comparison != 0 ? comparison : a.node.CompareTo(b.node);
            }));
        open.Add((fScore[fromNodeId], fromNodeId));

        var closed = new HashSet<int>();

        while (open.Count > 0)
        {
            var currentEntry = open.Min;
            open.Remove(currentEntry);
            int current = currentEntry.node;

            if (current == toNodeId)
            {
                var path = new List<int>();
                int node = toNodeId;
                while (cameFromEdge.ContainsKey(node))
                {
                    path.Add(cameFromEdge[node]);
                    node = cameFromNode[node];
                }

                path.Reverse();
                return path;
            }

            if (!closed.Add(current))
            {
                continue;
            }

            foreach (int edgeId in graph.GetOutgoingEdges(current))
            {
                var edge = graph.Edges[edgeId];
                int neighbor = edge.ToNodeId;
                if (closed.Contains(neighbor))
                {
                    continue;
                }

                float congestionMultiplier = congestion != null && edgeId < congestion.Length
                    ? congestion[edgeId]
                    : 1.0f;
                float edgeTime = edge.Length / (edge.SpeedLimit / congestionMultiplier);
                float tentativeG = gScore[current] + edgeTime;

                if (!gScore.TryGetValue(neighbor, out float currentG) || tentativeG < currentG)
                {
                    gScore[neighbor] = tentativeG;
                    fScore[neighbor] = tentativeG + Heuristic(neighbor);
                    cameFromEdge[neighbor] = edgeId;
                    cameFromNode[neighbor] = current;
                    open.Add((fScore[neighbor], neighbor));
                }
            }
        }

        return new List<int>();
    }

    /// <summary>
    /// Estimate travel time for a path (list of edge ids).
    /// </summary>
    public static float EstimateTime(RoadGraph graph, List<int> path, float[]? congestion = null)
    {
        float total = 0.0f;
        foreach (int edgeId in path)
        {
            var edge = graph.Edges[edgeId];
            float congestionMultiplier = congestion != null && edgeId < congestion.Length
                ? congestion[edgeId]
                : 1.0f;
            total += edge.Length / (edge.SpeedLimit / congestionMultiplier);
        }

        return total;
    }

    /// <summary>
    /// Estimate walk time as straight-line distance at walk speed.
    /// </summary>
    public static float EstimateWalkTime(RoadGraph graph, int fromNode, int toNode)
    {
        const float walkSpeed = 1.4f;
        float distance = graph.Nodes[fromNode].Position.DistanceTo(graph.Nodes[toNode].Position);
        return distance / walkSpeed;
    }
}
