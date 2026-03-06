using Godot;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class PedestrianGraphBuilderTests
{
    [Fact]
    public void Build_FourWayIntersectionProducesOneCrossingPerApproach()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildFourWayGraph(), new BuildingRegistry());

        int crossingCount = CountUniqueCrossings(graph);
        Assert.Equal(4, crossingCount);
    }

    [Fact]
    public void Build_TJunctionProducesOneCrossingPerApproach()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildTJunctionGraph(), new BuildingRegistry());

        int crossingCount = CountUniqueCrossings(graph);
        Assert.Equal(3, crossingCount);
    }

    [Fact]
    public void Build_DoesNotCreateAllToAllCrossingClique()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildFourWayGraph(), new BuildingRegistry());

        Assert.True(CountUniqueCrossings(graph) < 6, "unexpected all-to-all crossing clique");
    }

    [Fact]
    public void Build_FourWayIntersectionSharesFourCornerNodes()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildFourWayGraph(), new BuildingRegistry());

        int cornerNodeCount = graph.Edges
            .Where(edge => edge.Kind == PedestrianEdgeKind.Crossing)
            .SelectMany(edge => new[] { edge.FromNodeId, edge.ToNodeId })
            .Distinct()
            .Count();

        Assert.Equal(4, cornerNodeCount);
    }

    [Fact]
    public void Build_FourWayIntersectionKeepsSidewalkCornersOutOfJunctionCenter()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildFourWayGraph(), new BuildingRegistry());

        Assert.DoesNotContain(
            graph.Nodes,
            node => node.Kind == PedestrianNodeKind.Sidewalk && node.Position.DistanceTo(Vector3.Zero) < 2.0f);
    }

    [Fact]
    public void Build_FourWayIntersectionCrossingsDoNotPassThroughCenter()
    {
        PedestrianGraph graph = PedestrianGraphBuilder.Build(BuildFourWayGraph(), new BuildingRegistry());

        var crossingMidpoints = graph.Edges
            .Where(edge => edge.Kind == PedestrianEdgeKind.Crossing && edge.FromNodeId < edge.ToNodeId)
            .Select(edge => graph.Nodes[edge.FromNodeId].Position.Lerp(graph.Nodes[edge.ToNodeId].Position, 0.5f))
            .ToList();

        Assert.Equal(4, crossingMidpoints.Count);
        Assert.DoesNotContain(crossingMidpoints, midpoint => midpoint.DistanceTo(Vector3.Zero) < 2.0f);
    }

    private static int CountUniqueCrossings(PedestrianGraph graph)
    {
        return graph.Edges
            .Where(edge => edge.Kind == PedestrianEdgeKind.Crossing)
            .Select(edge => (Math.Min(edge.FromNodeId, edge.ToNodeId), Math.Max(edge.FromNodeId, edge.ToNodeId)))
            .Distinct()
            .Count();
    }

    private static RoadGraph BuildFourWayGraph()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0, Position = Vector3.Zero });
        graph.AddNode(new RoadGraph.Node { Id = 1, Position = new Vector3(0, 0, -10) });
        graph.AddNode(new RoadGraph.Node { Id = 2, Position = new Vector3(0, 0, 10) });
        graph.AddNode(new RoadGraph.Node { Id = 3, Position = new Vector3(10, 0, 0) });
        graph.AddNode(new RoadGraph.Node { Id = 4, Position = new Vector3(-10, 0, 0) });

        AddBidirectional(graph, 1, 0, new Vector3(0, 0, 1), new Vector3(-1, 0, 0), 3.1f);
        AddBidirectional(graph, 2, 0, new Vector3(0, 0, -1), new Vector3(1, 0, 0), 3.1f);
        AddBidirectional(graph, 3, 0, new Vector3(-1, 0, 0), new Vector3(0, 0, -1), 3.1f);
        AddBidirectional(graph, 4, 0, new Vector3(1, 0, 0), new Vector3(0, 0, 1), 3.1f);

        return graph;
    }

    private static RoadGraph BuildTJunctionGraph()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0, Position = Vector3.Zero });
        graph.AddNode(new RoadGraph.Node { Id = 1, Position = new Vector3(0, 0, -10) });
        graph.AddNode(new RoadGraph.Node { Id = 2, Position = new Vector3(0, 0, 10) });
        graph.AddNode(new RoadGraph.Node { Id = 3, Position = new Vector3(10, 0, 0) });

        AddBidirectional(graph, 1, 0, new Vector3(0, 0, 1), new Vector3(-1, 0, 0), 3.1f);
        AddBidirectional(graph, 2, 0, new Vector3(0, 0, -1), new Vector3(1, 0, 0), 3.1f);
        AddBidirectional(graph, 3, 0, new Vector3(-1, 0, 0), new Vector3(0, 0, -1), 3.1f);

        return graph;
    }

    private static void AddBidirectional(
        RoadGraph graph,
        int outerNodeId,
        int centreNodeId,
        Vector3 inwardDirection,
        Vector3 inwardPerpendicular,
        float renderWidth)
    {
        Vector3 centre = graph.Nodes[centreNodeId].Position;
        Vector3 outer = graph.Nodes[outerNodeId].Position;
        int edgeId = graph.Edges.Count;
        graph.AddEdge(new RoadGraph.Edge
        {
            Id = edgeId,
            FromNodeId = outerNodeId,
            ToNodeId = centreNodeId,
            Direction = inwardDirection,
            Perpendicular = inwardPerpendicular,
            Length = 10.0f,
            RenderWidth = renderWidth,
            Start = outer,
            End = centre,
        });
        graph.AddEdge(new RoadGraph.Edge
        {
            Id = edgeId + 1,
            FromNodeId = centreNodeId,
            ToNodeId = outerNodeId,
            Direction = -inwardDirection,
            Perpendicular = -inwardPerpendicular,
            Length = 10.0f,
            RenderWidth = renderWidth,
            Start = centre,
            End = outer,
        });
    }
}
