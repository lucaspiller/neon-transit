using Godot;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadGraphBuilderTests
{
    [Fact]
    public void Build_CarriesRoadClassAndCapabilitiesIntoGraph()
    {
        var network = new OrganicRoadGenerator.OrganicRoadNetwork
        {
            Nodes =
            [
                new OrganicRoadGenerator.RoadNode { Id = 0, Position = new Vector3(0f, 0f, 0f), IsArterial = false },
                new OrganicRoadGenerator.RoadNode { Id = 1, Position = new Vector3(10f, 0f, 0f), IsArterial = false },
                new OrganicRoadGenerator.RoadNode { Id = 2, Position = new Vector3(20f, 0f, 0f), IsArterial = true },
            ],
            Segments =
            [
                new OrganicRoadGenerator.RoadSegment
                {
                    FromNodeId = 0,
                    ToNodeId = 1,
                    IsArterial = false,
                    Class = OrganicRoadGenerator.RoadClass.Small,
                },
                new OrganicRoadGenerator.RoadSegment
                {
                    FromNodeId = 1,
                    ToNodeId = 2,
                    IsArterial = true,
                    Class = OrganicRoadGenerator.RoadClass.Medium,
                },
            ],
            SegmentProfiles =
            [
                [new Vector3(0f, 0f, 0f), new Vector3(10f, 0f, 0f)],
                [new Vector3(10f, 0f, 0f), new Vector3(20f, 0f, 0f)],
            ],
        };

        RoadGraph graph = RoadGraphBuilder.Build(network, seed: 1234);

        RoadGraph.Edge localEdge = Assert.Single(graph.Edges, edge => edge.FromNodeId == 0 && edge.ToNodeId == 1);
        Assert.Equal(RoadGraph.RoadClass.Small, localEdge.Class);
        Assert.Equal(1, localEdge.LanesPerDirection);
        Assert.False(localEdge.OvertakingAllowed);

        RoadGraph.Edge arterialEdge = Assert.Single(graph.Edges, edge => edge.FromNodeId == 1 && edge.ToNodeId == 2);
        Assert.Equal(RoadGraph.RoadClass.Medium, arterialEdge.Class);
        Assert.Equal(2, arterialEdge.LanesPerDirection);
        Assert.True(arterialEdge.OvertakingAllowed);
    }
}
