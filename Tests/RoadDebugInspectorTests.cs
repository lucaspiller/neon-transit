using Godot;
using Xunit;

namespace NeonTransit.Tests;

public class RoadDebugInspectorTests
{
    [Fact]
    public void DescribeRoad_IncludesSegmentTopologyAndProfile()
    {
        var network = new OrganicRoadGenerator.OrganicRoadNetwork
        {
            Nodes =
            [
                new OrganicRoadGenerator.RoadNode { Id = 0, Position = new Vector3(0f, 0f, 0f) },
                new OrganicRoadGenerator.RoadNode { Id = 1, Position = new Vector3(10f, 0f, 0f) },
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
            ],
            SegmentProfiles =
            [
                [new Vector3(0f, 0f, 0f), new Vector3(5f, 0.5f, 0f), new Vector3(10f, 0f, 0f)],
            ],
        };

        string description = OrganicRoadGenerator.DescribeRoadForDebug(network, 0);

        Assert.Contains("segment_index=0", description);
        Assert.Contains("from_node=0", description);
        Assert.Contains("to_node=1", description);
        Assert.Contains("class=Small", description);
        Assert.Contains("arterial=False", description);
        Assert.Contains("profile_points=3", description);
        Assert.Contains("(0,0,0)", description);
        Assert.Contains("(5,0.5,0)", description);
        Assert.Contains("(10,0,0)", description);
    }

    [Fact]
    public void TryFindClosestRoadInScreenSpace_PicksNearestPolylineWithinThreshold()
    {
        var projectedProfiles = new[]
        {
            new[] { new Vector2(0f, 0f), new Vector2(10f, 0f) },
            new[] { new Vector2(0f, 20f), new Vector2(10f, 20f) },
        };

        bool found = OrganicRoadGenerator.TryFindClosestRoadInScreenSpace(
            projectedProfiles,
            new Vector2(5f, 2f),
            maxDistancePixels: 6f,
            out int segmentIndex,
            out float distancePixels);

        Assert.True(found);
        Assert.Equal(0, segmentIndex);
        Assert.True(distancePixels < 3f);
    }
}
