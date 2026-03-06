using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class IntersectionSpacingValidatorTests
{
    [Fact]
    public void IsTooClose_ReturnsTrueInsideMinimumSpacing()
    {
        bool result = IntersectionSpacingValidator.IsTooClose(
            new IntersectionSpacingValidator.Point2(0f, 0f),
            new IntersectionSpacingValidator.Point2(6f, 0f),
            minimumSpacing: 8f);

        Assert.True(result);
    }

    [Fact]
    public void SegmentEncroachesOnIntersection_ReturnsTrueAwayFromEndpoints()
    {
        bool result = IntersectionSpacingValidator.SegmentEncroachesOnIntersection(
            new IntersectionSpacingValidator.Point2(0f, 0f),
            new IntersectionSpacingValidator.Point2(30f, 0f),
            new IntersectionSpacingValidator.Point2(15f, 3f),
            minimumSpacing: 5f,
            endpointExclusionDistance: 6f);

        Assert.True(result);
    }

    [Fact]
    public void SegmentEncroachesOnIntersection_IgnoresEndpointApproachZone()
    {
        bool result = IntersectionSpacingValidator.SegmentEncroachesOnIntersection(
            new IntersectionSpacingValidator.Point2(0f, 0f),
            new IntersectionSpacingValidator.Point2(30f, 0f),
            new IntersectionSpacingValidator.Point2(2f, 3f),
            minimumSpacing: 5f,
            endpointExclusionDistance: 6f);

        Assert.False(result);
    }
}
