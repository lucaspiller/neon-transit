using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class TreePlacementRulesTests
{
    [Fact]
    public void TreePlacementSize_UsesTerrainFootprintScale()
    {
        float placementSize = DecorationFootprints.TreePlacementSize(400f, terrainFootprintScale: 1.35f);

        Assert.Equal(540f, placementSize, precision: 3);
    }

    [Fact]
    public void IsWithinRoadBuffer_ReturnsTrueNearSegmentMidpoint()
    {
        var profile = new List<TreePlacementRules.Point2>
        {
            new(-30f, 0f),
            new(30f, 0f),
        };

        bool result = TreePlacementRules.IsWithinRoadBuffer(
            point: new TreePlacementRules.Point2(0f, 2.5f),
            roadProfile: profile,
            roadWidth: 4f,
            roadsideBuffer: 1f);

        Assert.True(result);
    }

    [Fact]
    public void IsWithinRoadBuffer_ReturnsFalseOutsideSurfaceAndBuffer()
    {
        var profile = new List<TreePlacementRules.Point2>
        {
            new(-30f, 0f),
            new(30f, 0f),
        };

        bool result = TreePlacementRules.IsWithinRoadBuffer(
            point: new TreePlacementRules.Point2(0f, 3.5f),
            roadProfile: profile,
            roadWidth: 4f,
            roadsideBuffer: 1f);

        Assert.False(result);
    }
}
