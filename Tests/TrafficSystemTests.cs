using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class TrafficSystemTests
{
    [Fact]
    public void FollowingModel_KeepsStandstillGapAndTimeGapWithoutOverlap()
    {
        const float speedLimit = 12.0f;
        const float leadSpeed = 0.0f;
        const float dt = 0.1f;

        float followerSpeed = 8.0f;
        float followerDistance = 0.0f;
        float leadDistance = 8.0f;

        for (int step = 0; step < 60; step++)
        {
            float gap = leadDistance - followerDistance;
            float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
                speedLimit,
                followerSpeed,
                gap,
                leadSpeed,
                comfortGapMultiplier: 1.0f);

            followerSpeed = TrafficFollowingModel.AdvanceSpeed(followerSpeed, targetSpeed, dt);
            followerDistance += followerSpeed * dt;
        }

        float finalGap = leadDistance - followerDistance;
        Assert.True(
            finalGap >= TrafficFollowingModel.MinimumStandstillGap - 0.05f,
            $"finalGap={finalGap}");
    }

    [Fact]
    public void FollowingModel_ReducesSpeedWhenTimeGapIsTooSmall()
    {
        float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
            speedLimit: 14.0f,
            currentSpeed: 9.0f,
            gapToLead: 6.0f,
            leadSpeed: 6.0f,
            comfortGapMultiplier: 1.0f);

        Assert.True(targetSpeed < 9.0f, $"targetSpeed={targetSpeed}");
        Assert.True(targetSpeed <= 6.0f, $"targetSpeed={targetSpeed}");
    }

    [Fact]
    public void FollowingModel_AllowsCruisingWhenGapIsComfortable()
    {
        float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
            speedLimit: 14.0f,
            currentSpeed: 7.0f,
            gapToLead: 40.0f,
            leadSpeed: 10.0f,
            comfortGapMultiplier: 1.0f);

        Assert.Equal(14.0f, targetSpeed);
    }
}
