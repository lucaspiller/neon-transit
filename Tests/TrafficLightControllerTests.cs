using Godot;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class TrafficLightControllerTests
{
    [Fact]
    public void Init_GroupsFourWayIntoTwoCorridors()
    {
        RoadGraph graph = BuildFourWayGraph();
        var controller = new TrafficLightController();

        controller.Init(graph, seed: 1234);

        TrafficLightController.LightState state = Assert.Single(controller.Lights.Values);
        Assert.Equal(2, state.ApproachGroups.Values.Distinct().Count());
    }

    [Fact]
    public void IsGreen_TreatsOppositeApproachesInSameCorridorAsGreenTogether()
    {
        RoadGraph graph = BuildFourWayGraph();
        var controller = new TrafficLightController();
        controller.Init(graph, seed: 1234);

        int northIn = 0;
        int southIn = 2;
        int eastIn = 4;

        Assert.Equal(
            controller.IsGreen(0, northIn, graph),
            controller.IsGreen(0, southIn, graph));
        Assert.NotEqual(
            controller.IsGreen(0, northIn, graph),
            controller.IsGreen(0, eastIn, graph));
    }

    [Fact]
    public void Init_GivesMainPhaseToThroughCorridorAtTJunction()
    {
        RoadGraph graph = BuildTJunctionGraph();
        var controller = new TrafficLightController();
        controller.Init(graph, seed: 1234);

        TrafficLightController.LightState state = Assert.Single(controller.Lights.Values);
        Assert.Equal(0, state.ApproachGroups[0]);
        Assert.Equal(0, state.ApproachGroups[2]);
        Assert.Equal(1, state.ApproachGroups[4]);
    }

    [Fact]
    public void IsGreen_EvaluatesPerIncomingApproach()
    {
        RoadGraph graph = BuildFourWayGraph();
        var controller = new TrafficLightController();
        controller.Init(graph, seed: 1234);

        Assert.True(controller.IsGreen(0, 0, graph));
        Assert.False(controller.IsGreen(0, 4, graph));
    }

    private static RoadGraph BuildFourWayGraph()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0, Position = Vector3.Zero, HasTrafficLight = true });
        graph.AddNode(new RoadGraph.Node { Id = 1, Position = new Vector3(0, 0, -10) });
        graph.AddNode(new RoadGraph.Node { Id = 2, Position = new Vector3(0, 0, 10) });
        graph.AddNode(new RoadGraph.Node { Id = 3, Position = new Vector3(10, 0, 0) });
        graph.AddNode(new RoadGraph.Node { Id = 4, Position = new Vector3(-10, 0, 0) });

        AddBidirectional(graph, 1, 0, new Vector3(0, 0, 1), new Vector3(-1, 0, 0), 0);
        AddBidirectional(graph, 2, 0, new Vector3(0, 0, -1), new Vector3(1, 0, 0), 2);
        AddBidirectional(graph, 3, 0, new Vector3(-1, 0, 0), new Vector3(0, 0, -1), 4);
        AddBidirectional(graph, 4, 0, new Vector3(1, 0, 0), new Vector3(0, 0, 1), 6);

        return graph;
    }

    private static RoadGraph BuildTJunctionGraph()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0, Position = Vector3.Zero, HasTrafficLight = true });
        graph.AddNode(new RoadGraph.Node { Id = 1, Position = new Vector3(0, 0, -14) });
        graph.AddNode(new RoadGraph.Node { Id = 2, Position = new Vector3(0, 0, 16) });
        graph.AddNode(new RoadGraph.Node { Id = 3, Position = new Vector3(12, 0, 0) });

        AddBidirectional(graph, 1, 0, new Vector3(0, 0, 1), new Vector3(-1, 0, 0), 0, length: 14);
        AddBidirectional(graph, 2, 0, new Vector3(0, 0, -1), new Vector3(1, 0, 0), 2, length: 16);
        AddBidirectional(graph, 3, 0, new Vector3(-1, 0, 0), new Vector3(0, 0, -1), 4, length: 12);

        return graph;
    }

    private static void AddBidirectional(
        RoadGraph graph,
        int outerNodeId,
        int centreNodeId,
        Vector3 inwardDirection,
        Vector3 inwardPerpendicular,
        int firstEdgeId,
        float length = 10.0f)
    {
        Vector3 centre = graph.Nodes[centreNodeId].Position;
        Vector3 outer = graph.Nodes[outerNodeId].Position;
        graph.AddEdge(new RoadGraph.Edge
        {
            Id = firstEdgeId,
            FromNodeId = outerNodeId,
            ToNodeId = centreNodeId,
            Direction = inwardDirection,
            Perpendicular = inwardPerpendicular,
            Length = length,
            SpeedLimit = 10.0f,
            Start = outer,
            End = centre,
        });
        graph.AddEdge(new RoadGraph.Edge
        {
            Id = firstEdgeId + 1,
            FromNodeId = centreNodeId,
            ToNodeId = outerNodeId,
            Direction = -inwardDirection,
            Perpendicular = -inwardPerpendicular,
            Length = length,
            SpeedLimit = 10.0f,
            Start = centre,
            End = outer,
        });
    }
}
