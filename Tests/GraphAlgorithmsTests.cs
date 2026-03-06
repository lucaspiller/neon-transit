using System.Collections.Generic;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class GraphAlgorithmsTests
{
    [Fact]
    public void MstConnectsAllNodes()
    {
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(1, 2, 2.0f),
            new(0, 2, 3.0f),
        };

        var mst = GraphAlgorithms.MinimumSpanningTree(3, edges);

        Assert.Equal(2, mst.Count);
        Assert.Contains(mst, e => e.From == 0 && e.To == 1);
        Assert.Contains(mst, e => e.From == 1 && e.To == 2);
    }

    [Fact]
    public void MstPlusExtraEdgesAddsLoops()
    {
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(1, 2, 2.0f),
            new(0, 2, 3.0f),
            new(2, 3, 1.5f),
            new(1, 3, 4.0f),
        };

        var result = GraphAlgorithms.MstPlusExtraEdges(4, edges, 0.5f, seed: 42);

        Assert.True(result.Count >= 3);
    }

    [Fact]
    public void MstHandlesDisconnectedComponents()
    {
        var edges = new List<GraphAlgorithms.WeightedEdge>
        {
            new(0, 1, 1.0f),
            new(2, 3, 2.0f),
        };

        var mst = GraphAlgorithms.MinimumSpanningTree(4, edges);

        Assert.Equal(2, mst.Count);
    }
}
