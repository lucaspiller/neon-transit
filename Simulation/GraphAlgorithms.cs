using System;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Simulation;

public static class GraphAlgorithms
{
    public readonly record struct WeightedEdge(int From, int To, float Weight);

    public static List<WeightedEdge> MinimumSpanningTree(int nodeCount, List<WeightedEdge> edges)
    {
        var sortedEdges = edges.OrderBy(edge => edge.Weight).ToList();
        var parent = new int[nodeCount];
        var rank = new int[nodeCount];
        for (int i = 0; i < nodeCount; i++)
        {
            parent[i] = i;
        }

        var result = new List<WeightedEdge>();
        foreach (var edge in sortedEdges)
        {
            int rootA = Find(parent, edge.From);
            int rootB = Find(parent, edge.To);
            if (rootA == rootB)
            {
                continue;
            }

            result.Add(edge);
            Union(parent, rank, rootA, rootB);
            if (result.Count == nodeCount - 1)
            {
                break;
            }
        }

        return result;
    }

    public static List<WeightedEdge> MstPlusExtraEdges(
        int nodeCount,
        List<WeightedEdge> edges,
        float extraFraction,
        uint seed)
    {
        var mst = MinimumSpanningTree(nodeCount, edges);
        var mstKeys = new HashSet<(int, int)>();
        foreach (var edge in mst)
        {
            mstKeys.Add(NormalizeEdge(edge));
        }

        var remainingEdges = edges
            .Where(edge => !mstKeys.Contains(NormalizeEdge(edge)))
            .OrderBy(edge => edge.Weight)
            .ToList();

        var rng = new Random((int)seed);
        var result = new List<WeightedEdge>(mst);
        foreach (var edge in remainingEdges)
        {
            if (rng.NextDouble() < extraFraction)
            {
                result.Add(edge);
            }
        }

        return result;
    }

    private static (int, int) NormalizeEdge(WeightedEdge edge)
    {
        return (Math.Min(edge.From, edge.To), Math.Max(edge.From, edge.To));
    }

    private static int Find(int[] parent, int node)
    {
        while (parent[node] != node)
        {
            parent[node] = parent[parent[node]];
            node = parent[node];
        }

        return node;
    }

    private static void Union(int[] parent, int[] rank, int a, int b)
    {
        if (rank[a] < rank[b])
        {
            (a, b) = (b, a);
        }

        parent[b] = a;
        if (rank[a] == rank[b])
        {
            rank[a]++;
        }
    }
}
