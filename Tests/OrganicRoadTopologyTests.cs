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

    [Fact]
    public void EnforceMinimumIntersectionSpacing_RemovesTooCloseResolvedIntersections()
    {
        var nodes = new[]
        {
            new OrganicRoadTopology.TopologyNode(0, -12f, 0f),
            new OrganicRoadTopology.TopologyNode(1, 12f, 0f),
            new OrganicRoadTopology.TopologyNode(2, -2f, -8f),
            new OrganicRoadTopology.TopologyNode(3, -2f, 8f),
            new OrganicRoadTopology.TopologyNode(4, 2f, -8f),
            new OrganicRoadTopology.TopologyNode(5, 2f, 8f),
        };

        var segments = new[]
        {
            new OrganicRoadTopology.TopologySegment(0, 1, true),
            new OrganicRoadTopology.TopologySegment(2, 3, false),
            new OrganicRoadTopology.TopologySegment(4, 5, false),
        };

        OrganicRoadTopology.PlanarizedNetwork planarized = OrganicRoadTopology.Planarize(nodes, segments, snapTolerance: 0.5f);
        OrganicRoadTopology.PlanarizedNetwork resolved = OrganicRoadTopology.EnforceMinimumIntersectionSpacing(planarized, minimumSpacing: 6.0f);

        var degreeMap = resolved.Segments
            .SelectMany(segment => new[] { segment.FromId, segment.ToId })
            .GroupBy(id => id)
            .ToDictionary(group => group.Key, group => group.Count());

        var intersectionNodes = resolved.Nodes
            .Where(node => degreeMap.GetValueOrDefault(node.Id) >= 3)
            .ToList();

        Assert.All(intersectionNodes, nodeA =>
            Assert.All(intersectionNodes.Where(nodeB => nodeB.Id != nodeA.Id), nodeB =>
                Assert.True(
                    Distance(nodeA, nodeB) >= 6.0f,
                    $"intersections too close: {nodeA.Id} and {nodeB.Id}")));
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesDuplicateSegmentsBetweenSameNodes()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
                new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(0, 1, false),
                new OrganicRoadTopology.TopologySegment(0, 1, true),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.True(cleaned.Segments[0].IsArterial);
    }

    [Fact]
    public void CleanupResolvedTopology_CollapsesNearParallelDuplicateCorridors()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
                new OrganicRoadTopology.TopologyNode(1, 20f, 0f),
                new OrganicRoadTopology.TopologyNode(2, 1.5f, 1.0f),
                new OrganicRoadTopology.TopologyNode(3, 21.0f, 1.2f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(0, 1, true),
                new OrganicRoadTopology.TopologySegment(2, 3, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.True(cleaned.Segments[0].IsArterial);
        Assert.Equal(2, cleaned.Nodes.Count);
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesDuplicateCorridorChainsBetweenSameAnchors()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
                new OrganicRoadTopology.TopologyNode(1, 20f, 0f),
                new OrganicRoadTopology.TopologyNode(2, 1.5f, 1.0f),
                new OrganicRoadTopology.TopologyNode(3, 10f, 1.2f),
                new OrganicRoadTopology.TopologyNode(4, 21.0f, 1.1f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(0, 1, true),
                new OrganicRoadTopology.TopologySegment(2, 3, false),
                new OrganicRoadTopology.TopologySegment(3, 4, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.Equal(2, cleaned.Nodes.Count);
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesDuplicateCorridorChainWhenOneEndIsSplitByTinyNode()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
                new OrganicRoadTopology.TopologyNode(1, 20f, 0f),
                new OrganicRoadTopology.TopologyNode(2, 1.2f, 0.8f),
                new OrganicRoadTopology.TopologyNode(3, 10f, 1.1f),
                new OrganicRoadTopology.TopologyNode(4, 21.0f, 1.0f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(0, 1, true),
                new OrganicRoadTopology.TopologySegment(0, 2, false),
                new OrganicRoadTopology.TopologySegment(2, 3, false),
                new OrganicRoadTopology.TopologySegment(3, 4, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.True(cleaned.Segments[0].IsArterial);
        Assert.Equal(2, cleaned.Nodes.Count);
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesLoggedArterialTriangleDuplicate()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(26, -136.352f, 197.072f),
                new OrganicRoadTopology.TopologyNode(48, -117.73f, 188.71f),
                new OrganicRoadTopology.TopologyNode(92, -111.154f, 178.978f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(26, 92, true),
                new OrganicRoadTopology.TopologySegment(26, 48, true),
                new OrganicRoadTopology.TopologySegment(48, 92, true),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.Contains(cleaned.Segments, segment => segment.FromId == 26 && segment.ToId == 92 && segment.IsArterial);
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesLoggedLocalTriangleDuplicate()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(303, -11.653f, 149.165f),
                new OrganicRoadTopology.TopologyNode(307, -24.583f, 149.828f),
                new OrganicRoadTopology.TopologyNode(313, -31.428f, 156.614f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(303, 307, false),
                new OrganicRoadTopology.TopologySegment(307, 313, false),
                new OrganicRoadTopology.TopologySegment(303, 313, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.Contains(cleaned.Segments, segment => segment.FromId == 303 && segment.ToId == 313 && !segment.IsArterial);
    }

    [Fact]
    public void CleanupResolvedTopology_RemovesLoggedLocalThreeHopDuplicate()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(20, -81.728f, 151.099f),
                new OrganicRoadTopology.TopologyNode(315, -86.274f, 161.216f),
                new OrganicRoadTopology.TopologyNode(91, -81.802f, 179.24f),
                new OrganicRoadTopology.TopologyNode(142, -79.795f, 170.834f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(20, 315, false),
                new OrganicRoadTopology.TopologySegment(91, 315, false),
                new OrganicRoadTopology.TopologySegment(91, 142, false),
                new OrganicRoadTopology.TopologySegment(20, 142, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.Contains(cleaned.Segments, segment => segment.FromId == 20 && segment.ToId == 142 && !segment.IsArterial);
    }

    [Fact]
    public void CleanupResolvedTopology_PrunesShortDeadEndSpurs()
    {
        var network = new OrganicRoadTopology.PlanarizedNetwork(
            new[]
            {
                new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
                new OrganicRoadTopology.TopologyNode(1, 10f, 0f),
                new OrganicRoadTopology.TopologyNode(2, 12f, 0f),
            }.ToList(),
            new[]
            {
                new OrganicRoadTopology.TopologySegment(0, 1, true),
                new OrganicRoadTopology.TopologySegment(1, 2, false),
            }.ToList());

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            network,
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        Assert.Single(cleaned.Segments);
        Assert.DoesNotContain(cleaned.Segments, segment =>
            (segment.FromId == 1 && segment.ToId == 2) ||
            (segment.FromId == 2 && segment.ToId == 1));
    }

    [Fact]
    public void CleanupResolvedTopology_CapsOversizedIntersectionDegree()
    {
        var nodes = new[]
        {
            new OrganicRoadTopology.TopologyNode(0, 0f, 0f),
            new OrganicRoadTopology.TopologyNode(1, 20f, 0f),
            new OrganicRoadTopology.TopologyNode(2, -20f, 0f),
            new OrganicRoadTopology.TopologyNode(3, 0f, 20f),
            new OrganicRoadTopology.TopologyNode(4, 0f, -20f),
            new OrganicRoadTopology.TopologyNode(5, 8f, 8f),
            new OrganicRoadTopology.TopologyNode(6, -8f, 8f),
            new OrganicRoadTopology.TopologyNode(7, 8f, -8f),
        };

        var segments = new[]
        {
            new OrganicRoadTopology.TopologySegment(0, 1, true),
            new OrganicRoadTopology.TopologySegment(0, 2, true),
            new OrganicRoadTopology.TopologySegment(0, 3, true),
            new OrganicRoadTopology.TopologySegment(0, 4, true),
            new OrganicRoadTopology.TopologySegment(0, 5, false),
            new OrganicRoadTopology.TopologySegment(0, 6, false),
            new OrganicRoadTopology.TopologySegment(0, 7, false),
        };

        OrganicRoadTopology.PlanarizedNetwork cleaned = OrganicRoadTopology.CleanupResolvedTopology(
            new OrganicRoadTopology.PlanarizedNetwork(nodes.ToList(), segments.ToList()),
            minimumLeafSegmentLength: 4.0f,
            maximumIntersectionDegree: 4);

        int centreDegree = cleaned.Segments.Count(segment => segment.FromId == 0 || segment.ToId == 0);
        Assert.True(centreDegree <= 4, $"intersection degree was {centreDegree}");
        Assert.Equal(4, centreDegree);
        Assert.DoesNotContain(cleaned.Segments, segment => !segment.IsArterial && (segment.FromId == 0 || segment.ToId == 0));
    }

    private static float Distance(OrganicRoadTopology.TopologyNode a, OrganicRoadTopology.TopologyNode b)
    {
        float dx = a.X - b.X;
        float dz = a.Z - b.Z;
        return MathF.Sqrt(dx * dx + dz * dz);
    }
}
