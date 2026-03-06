using System;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Simulation;

public static class RoadSmoothing
{
    public readonly record struct Point2(float X, float Y);
    public readonly record struct Segment(int FromId, int ToId);

    public static List<Point2> SmoothChain(IReadOnlyList<Point2> points)
    {
        if (points.Count <= 2)
        {
            return points.ToList();
        }

        var result = new List<Point2>(points.Count) { points[0] };
        for (int i = 1; i < points.Count - 1; i++)
        {
            Point2 previous = points[i - 1];
            Point2 current = points[i];
            Point2 next = points[i + 1];
            result.Add(new Point2(
                previous.X * 0.25f + current.X * 0.5f + next.X * 0.25f,
                previous.Y * 0.25f + current.Y * 0.5f + next.Y * 0.25f));
        }

        result.Add(points[^1]);
        return result;
    }

    public static List<List<int>> ExtractDegreeTwoChains(
        IReadOnlyList<Point2> nodes,
        IReadOnlyList<Segment> segments)
    {
        var adjacency = BuildAdjacency(segments);
        var usedSegments = new HashSet<(int, int)>();
        var chains = new List<List<int>>();

        foreach (int startNode in adjacency.Keys.OrderBy(id => id))
        {
            if (adjacency[startNode].Count == 0)
            {
                continue;
            }

            foreach (int nextNode in adjacency[startNode].OrderBy(id => id))
            {
                (int a, int b) edgeKey = Normalize(startNode, nextNode);
                if (usedSegments.Contains(edgeKey))
                {
                    continue;
                }

                var chain = new List<int> { startNode, nextNode };
                usedSegments.Add(edgeKey);

                int previous = startNode;
                int current = nextNode;
                while (adjacency.TryGetValue(current, out List<int>? neighbours))
                {
                    List<int> candidates = neighbours
                        .Where(id => id != previous && !usedSegments.Contains(Normalize(current, id)))
                        .OrderBy(id => id)
                        .ToList();
                    if (candidates.Count == 0)
                    {
                        break;
                    }

                    int chosen = ChooseNext(nodes, previous, current, candidates);
                    usedSegments.Add(Normalize(current, chosen));
                    chain.Add(chosen);
                    previous = current;
                    current = chosen;

                    if (adjacency[current].Count != 2)
                    {
                        break;
                    }
                }

                if (chain.Count >= 3)
                {
                    chains.Add(chain);
                }
            }
        }

        return chains;
    }

    private static Dictionary<int, List<int>> BuildAdjacency(IReadOnlyList<Segment> segments)
    {
        var adjacency = new Dictionary<int, List<int>>();
        foreach (Segment segment in segments)
        {
            if (!adjacency.TryGetValue(segment.FromId, out List<int>? from))
            {
                from = new List<int>();
                adjacency[segment.FromId] = from;
            }

            if (!adjacency.TryGetValue(segment.ToId, out List<int>? to))
            {
                to = new List<int>();
                adjacency[segment.ToId] = to;
            }

            from.Add(segment.ToId);
            to.Add(segment.FromId);
        }

        return adjacency;
    }

    private static int ChooseNext(
        IReadOnlyList<Point2> nodes,
        int previousId,
        int currentId,
        IReadOnlyList<int> candidates)
    {
        Point2 previous = nodes[previousId];
        Point2 current = nodes[currentId];
        float incomingX = current.X - previous.X;
        float incomingY = current.Y - previous.Y;
        float incomingLength = MathF.Sqrt(incomingX * incomingX + incomingY * incomingY);
        if (incomingLength <= 0.0001f)
        {
            return candidates[0];
        }

        int bestId = candidates[0];
        float bestScore = float.MinValue;
        foreach (int candidateId in candidates)
        {
            Point2 candidate = nodes[candidateId];
            float outgoingX = candidate.X - current.X;
            float outgoingY = candidate.Y - current.Y;
            float outgoingLength = MathF.Sqrt(outgoingX * outgoingX + outgoingY * outgoingY);
            if (outgoingLength <= 0.0001f)
            {
                continue;
            }

            float score = (incomingX * outgoingX + incomingY * outgoingY) / (incomingLength * outgoingLength);
            if (score > bestScore)
            {
                bestScore = score;
                bestId = candidateId;
            }
        }

        return bestId;
    }

    private static (int, int) Normalize(int a, int b)
    {
        return (Math.Min(a, b), Math.Max(a, b));
    }
}
