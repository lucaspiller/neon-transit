using System;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadSurfacePathTests
{
    [Fact]
    public void BuildProfile_PreservesEndpoints()
    {
        var points = RoadSurfacePath.BuildProfile(
            startX: 0f,
            startZ: 0f,
            startY: 1f,
            endX: 10f,
            endZ: 0f,
            endY: 3f,
            maxStepLength: 4f,
            clearance: 0.5f,
            sampleTerrainHeight: (_, _) => 0f);

        Assert.Equal(0f, points[0].X, 3);
        Assert.Equal(0f, points[0].Z, 3);
        Assert.Equal(1f, points[0].Y, 3);
        Assert.Equal(10f, points[^1].X, 3);
        Assert.Equal(0f, points[^1].Z, 3);
        Assert.Equal(3f, points[^1].Y, 3);
    }

    [Fact]
    public void BuildProfile_LiftsMidpointAboveTerrainHump()
    {
        var points = RoadSurfacePath.BuildProfile(
            startX: 0f,
            startZ: 0f,
            startY: 1f,
            endX: 10f,
            endZ: 0f,
            endY: 1f,
            maxStepLength: 2f,
            clearance: 0.4f,
            sampleTerrainHeight: (x, _) => x >= 4f && x <= 6f ? 3f : 0f);

        Assert.Contains(points, p => p.X >= 4f && p.X <= 6f && p.Y >= 3.4f - 0.001f);
    }

    [Fact]
    public void BuildProfile_AddsIntermediateSamplesForLongSegments()
    {
        var points = RoadSurfacePath.BuildProfile(
            startX: 0f,
            startZ: 0f,
            startY: 0f,
            endX: 20f,
            endZ: 0f,
            endY: 0f,
            maxStepLength: 5f,
            clearance: 0.2f,
            sampleTerrainHeight: (_, _) => 0f);

        Assert.Equal(5, points.Count);
    }

    [Fact]
    public void BuildProfile_AccountsForTerrainUnderRoadWidth()
    {
        var points = RoadSurfacePath.BuildProfile(
            startX: 0f,
            startZ: 0f,
            startY: 1f,
            endX: 10f,
            endZ: 0f,
            endY: 1f,
            maxStepLength: 2f,
            clearance: 0.4f,
            sampleTerrainHeight: (_, z) => z >= 2f ? 3f : 0f,
            lateralSampleHalfWidth: 3f);

        Assert.Contains(points, p => p.X >= 4f && p.X <= 6f && p.Y >= 3.4f - 0.001f);
    }

    [Fact]
    public void BuildSegments_UsesIntermediateProfilePoints()
    {
        var profile = new[]
        {
            new RoadSurfacePath.Point3(0f, 1f, 0f),
            new RoadSurfacePath.Point3(5f, 3.4f, 0f),
            new RoadSurfacePath.Point3(10f, 1f, 0f),
        };

        var segments = RoadSurfacePath.BuildSegments(profile);

        Assert.Equal(2, segments.Count);
        Assert.Equal(0f, segments[0].Start.X, 3);
        Assert.Equal(5f, segments[0].End.X, 3);
        Assert.Equal(5f, segments[1].Start.X, 3);
        Assert.Equal(10f, segments[1].End.X, 3);
    }

    [Fact]
    public void BuildProfile_RefinesUntilClearanceValidatorFindsNoViolations()
    {
        var points = RoadSurfacePath.BuildProfile(
            startX: 0f,
            startZ: 0f,
            startY: 1f,
            endX: 10f,
            endZ: 0f,
            endY: 1f,
            maxStepLength: 10f,
            clearance: 0.4f,
            sampleTerrainHeight: (x, _) => x >= 4.5f && x <= 5.5f ? 3f : 0f);

        var strip = new RoadClearanceValidator.RoadStrip(
            "refined",
            points.ConvertAll(p => new RoadClearanceValidator.Point3(p.X, p.Y, p.Z)),
            Width: 4f);

        var violations = RoadClearanceValidator.FindViolations(
            new[] { strip },
            sampleTerrainHeight: (x, _) => x >= 4.5f && x <= 5.5f ? 3f : 0f,
            longitudinalStep: 0.5f,
            lateralSamples: 3,
            terrainTolerance: 0.01f,
            maxViolations: 8);

        Assert.Empty(violations);
    }
}
