using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadSmoothingTests
{
    [Fact]
    public void SmoothChain_PreservesEndpoints()
    {
        var points = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(10f, 10f),
        };

        var result = RoadSmoothing.SmoothChain(points);

        Assert.Equal(points[0], result[0]);
        Assert.Equal(points[^1], result[^1]);
    }

    [Fact]
    public void SmoothChain_LeavesStraightLineOnAxis()
    {
        var points = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(20f, 0f),
        };

        var result = RoadSmoothing.SmoothChain(points);
        Assert.All(result, p => Assert.InRange(p.Y, -0.001f, 0.001f));
    }

    [Fact]
    public void ExtractChains_SkipsJunctionNodes()
    {
        var nodes = new[]
        {
            new RoadSmoothing.Point2(0f, 0f),
            new RoadSmoothing.Point2(10f, 0f),
            new RoadSmoothing.Point2(20f, 0f),
            new RoadSmoothing.Point2(10f, 10f),
        };

        var segments = new[]
        {
            new RoadSmoothing.Segment(0, 1),
            new RoadSmoothing.Segment(1, 2),
            new RoadSmoothing.Segment(1, 3),
        };

        var chains = RoadSmoothing.ExtractDegreeTwoChains(nodes, segments);

        Assert.Single(chains);
        Assert.Equal(new[] { 0, 1, 2 }, chains[0]);
    }
}
