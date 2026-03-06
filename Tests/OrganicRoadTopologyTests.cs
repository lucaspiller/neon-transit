using System;
using System.Linq;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class OrganicRoadTopologyTests
{
    [Fact]
    public void CandidateEdges_OnlyUseNearbyNeighbours()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, 0f, 0f),
            new OrganicRoadTopology.DistrictPoint(1, 12f, 0f),
            new OrganicRoadTopology.DistrictPoint(2, 24f, 0f),
            new OrganicRoadTopology.DistrictPoint(3, 0f, 12f),
            new OrganicRoadTopology.DistrictPoint(4, 120f, 120f),
        };

        var edges = OrganicRoadTopology.BuildCandidateEdges(
            districts,
            maxNeighboursPerDistrict: 2,
            maxEdgeLength: 40f);

        Assert.DoesNotContain(edges, e =>
            (e.From == 0 && e.To == 4) || (e.From == 4 && e.To == 0));
    }

    [Fact]
    public void PerimeterRing_ConnectsOuterDistrictsInAngleOrder()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, 0f, 20f),
            new OrganicRoadTopology.DistrictPoint(1, 20f, 0f),
            new OrganicRoadTopology.DistrictPoint(2, 0f, -20f),
            new OrganicRoadTopology.DistrictPoint(3, -20f, 0f),
            new OrganicRoadTopology.DistrictPoint(4, 0f, 0f),
        };

        var ring = OrganicRoadTopology.BuildPerimeterRingEdges(districts, 4);

        Assert.Equal(4, ring.Count);
        Assert.All(ring, edge => Assert.NotEqual(4, edge.From));
        Assert.All(ring, edge => Assert.NotEqual(4, edge.To));
    }

    [Fact]
    public void ArterialEdgeSet_DoesNotInventAllPairsShortcuts()
    {
        var districts = new[]
        {
            new OrganicRoadTopology.DistrictPoint(0, -30f, 0f),
            new OrganicRoadTopology.DistrictPoint(1, -10f, 18f),
            new OrganicRoadTopology.DistrictPoint(2, 12f, 16f),
            new OrganicRoadTopology.DistrictPoint(3, 30f, -2f),
            new OrganicRoadTopology.DistrictPoint(4, 10f, -22f),
            new OrganicRoadTopology.DistrictPoint(5, -16f, -20f),
        };

        var chosen = OrganicRoadTopology.BuildArterialEdgeSet(
            districts,
            seed: 42,
            maxNeighboursPerDistrict: 3,
            extraEdgeRatio: 0.2f);

        var candidates = OrganicRoadTopology.BuildCandidateEdges(districts, 3, 90f)
            .Concat(OrganicRoadTopology.BuildPerimeterRingEdges(districts, 5))
            .Select(e => (Math.Min(e.From, e.To), Math.Max(e.From, e.To)))
            .ToHashSet();

        Assert.All(chosen, edge =>
            Assert.Contains((Math.Min(edge.From, edge.To), Math.Max(edge.From, edge.To)), candidates));
    }

    [Fact]
    public void Planarize_SplitsSimpleXCrossing()
    {
        var nodes = new[]
        {
            new OrganicRoadTopology.TopologyNode(0, -10f, 0f),
            new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
            new OrganicRoadTopology.TopologyNode(2, 0f, -10f),
            new OrganicRoadTopology.TopologyNode(3, 0f, 10f),
        };

        var segments = new[]
        {
            new OrganicRoadTopology.TopologySegment(0, 1, true),
            new OrganicRoadTopology.TopologySegment(2, 3, true),
        };

        var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 0.5f);

        Assert.Equal(5, result.Nodes.Count);
        Assert.Equal(4, result.Segments.Count);
    }

    [Fact]
    public void Planarize_MergesEndpointOntoNearbySegment()
    {
        var nodes = new[]
        {
            new OrganicRoadTopology.TopologyNode(0, -10f, 0f),
            new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
            new OrganicRoadTopology.TopologyNode(2, 0f, -10f),
            new OrganicRoadTopology.TopologyNode(3, 0.2f, -0.4f),
        };

        var segments = new[]
        {
            new OrganicRoadTopology.TopologySegment(0, 1, true),
            new OrganicRoadTopology.TopologySegment(2, 3, false),
        };

        var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 1.0f);

        Assert.Equal(5, result.Nodes.Count);
        Assert.Equal(4, result.Segments.Count);
    }

    [Fact]
    public void Planarize_ResultHasNoRemainingCrossings()
    {
        var nodes = new[]
        {
            new OrganicRoadTopology.TopologyNode(0, -12f, 0f),
            new OrganicRoadTopology.TopologyNode(1, 12f, 0f),
            new OrganicRoadTopology.TopologyNode(2, 0f, -12f),
            new OrganicRoadTopology.TopologyNode(3, 0f, 12f),
            new OrganicRoadTopology.TopologyNode(4, -8f, -8f),
            new OrganicRoadTopology.TopologyNode(5, 8f, 8f),
        };

        var segments = new[]
        {
            new OrganicRoadTopology.TopologySegment(0, 1, true),
            new OrganicRoadTopology.TopologySegment(2, 3, true),
            new OrganicRoadTopology.TopologySegment(4, 5, false),
        };

        var result = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 0.5f);
        Assert.False(OrganicRoadTopology.HasCrossingSegments(result.Nodes, result.Segments));
    }
}
