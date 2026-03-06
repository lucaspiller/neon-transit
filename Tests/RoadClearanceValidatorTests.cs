using System;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadClearanceValidatorTests
{
    [Fact]
    public void FindViolations_ReturnsNoneWhenStripStaysAboveTerrain()
    {
        var strip = new RoadClearanceValidator.RoadStrip(
            "ok",
            new[]
            {
                new RoadClearanceValidator.Point3(0f, 2f, 0f),
                new RoadClearanceValidator.Point3(10f, 2f, 0f),
            },
            Width: 4f);

        var result = RoadClearanceValidator.FindViolations(
            new[] { strip },
            sampleTerrainHeight: (_, _) => 0f);

        Assert.Empty(result);
    }

    [Fact]
    public void FindViolations_DetectsPenetrationOnSideSlope()
    {
        var strip = new RoadClearanceValidator.RoadStrip(
            "side-slope",
            new[]
            {
                new RoadClearanceValidator.Point3(0f, 1f, 0f),
                new RoadClearanceValidator.Point3(10f, 1f, 0f),
            },
            Width: 6f);

        var result = RoadClearanceValidator.FindViolations(
            new[] { strip },
            sampleTerrainHeight: (_, z) => z >= 2f ? 2f : 0f,
            longitudinalStep: 1f,
            lateralSamples: 5,
            terrainTolerance: 0.01f,
            maxViolations: 8);

        Assert.NotEmpty(result);
        Assert.Contains(result, violation => violation.StripId == "side-slope");
        Assert.True(result[0].TerrainY > result[0].RoadY);
    }

    [Fact]
    public void FindViolations_SamplesIntermediatePointsAlongLength()
    {
        var strip = new RoadClearanceValidator.RoadStrip(
            "mid-hump",
            new[]
            {
                new RoadClearanceValidator.Point3(0f, 1f, 0f),
                new RoadClearanceValidator.Point3(10f, 1f, 0f),
            },
            Width: 4f);

        var result = RoadClearanceValidator.FindViolations(
            new[] { strip },
            sampleTerrainHeight: (x, _) => MathF.Abs(x - 5f) < 0.5f ? 2f : 0f,
            longitudinalStep: 1f,
            lateralSamples: 3,
            terrainTolerance: 0.01f,
            maxViolations: 8);

        Assert.NotEmpty(result);
        Assert.Contains(result, violation => violation.X > 4f && violation.X < 6f);
    }
}
