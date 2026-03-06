using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class RoadProximityValidatorTests
{
    [Fact]
    public void HasParallelConflict_ReturnsTrueForCloseParallelSegmentsAwayFromEndpoints()
    {
        bool result = RoadProximityValidator.HasParallelConflict(
            new RoadProximityValidator.Point2(0f, 0f),
            new RoadProximityValidator.Point2(30f, 0f),
            candidateWidth: 3f,
            new RoadProximityValidator.Point2(0f, 2f),
            new RoadProximityValidator.Point2(30f, 2f),
            existingWidth: 3f,
            endpointExclusionDistance: 6f,
            spacingBuffer: 0.25f,
            parallelAngleThresholdRadians: MathF.PI / 8f);

        Assert.True(result);
    }

    [Fact]
    public void HasParallelConflict_IgnoresCloseApproachInsideEndpointExclusionZone()
    {
        bool result = RoadProximityValidator.HasParallelConflict(
            new RoadProximityValidator.Point2(0f, 0f),
            new RoadProximityValidator.Point2(20f, 0f),
            candidateWidth: 3f,
            new RoadProximityValidator.Point2(0f, 1.5f),
            new RoadProximityValidator.Point2(8f, 6f),
            existingWidth: 3f,
            endpointExclusionDistance: 6f,
            spacingBuffer: 0.25f,
            parallelAngleThresholdRadians: MathF.PI / 8f);

        Assert.False(result);
    }

    [Fact]
    public void HasParallelConflict_AllowsPerpendicularCrossing()
    {
        bool result = RoadProximityValidator.HasParallelConflict(
            new RoadProximityValidator.Point2(0f, 0f),
            new RoadProximityValidator.Point2(30f, 0f),
            candidateWidth: 3f,
            new RoadProximityValidator.Point2(15f, -15f),
            new RoadProximityValidator.Point2(15f, 15f),
            existingWidth: 3f,
            endpointExclusionDistance: 6f,
            spacingBuffer: 0.25f,
            parallelAngleThresholdRadians: MathF.PI / 8f);

        Assert.False(result);
    }
}
