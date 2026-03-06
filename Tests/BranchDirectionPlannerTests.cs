using System;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class BranchDirectionPlannerTests
{
    [Fact]
    public void PrimaryBranchAngles_StayNearPerpendicularToParent()
    {
        var angles = BranchDirectionPlanner.BuildPrimaryAngles(
            parentAngleRadians: 0f,
            branchPairs: 2,
            seed: 42);

        Assert.All(angles, angle =>
        {
            float delta = BranchDirectionPlanner.SmallestAngleDelta(angle, MathF.PI * 0.5f);
            float other = BranchDirectionPlanner.SmallestAngleDelta(angle, -MathF.PI * 0.5f);
            Assert.True(MathF.Min(MathF.Abs(delta), MathF.Abs(other)) < 0.75f);
        });
    }

    [Fact]
    public void PrimaryBranchAngles_ArriveAsLeftRightPairs()
    {
        var angles = BranchDirectionPlanner.BuildPrimaryAngles(0f, 1, seed: 99);
        Assert.Equal(2, angles.Count);
        Assert.True(angles[0] * angles[1] < 0f);
    }

    [Fact]
    public void SubBranchAngle_StaysCloseToIncomingDirection()
    {
        float angle = BranchDirectionPlanner.BuildSubBranchAngle(
            incomingAngleRadians: 1.0f,
            seed: 123);

        float delta = MathF.Abs(BranchDirectionPlanner.SmallestAngleDelta(angle, 1.0f));
        Assert.InRange(delta, 0f, 0.8f);
    }
}
