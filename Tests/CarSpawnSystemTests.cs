using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class CarSpawnSystemTests
{
    [Fact]
    public void CreateTraits_UsesSeededDeterministicVariationWithinTightBounds()
    {
        Car first = CarSpawnTraits.Create(
            seed: 12345,
            residenceBuildingId: 10,
            workplaceBuildingId: 20,
            spawnIndex: 0,
            accentIndex: 7,
            currentEdgeId: 4);
        Car second = CarSpawnTraits.Create(
            seed: 12345,
            residenceBuildingId: 11,
            workplaceBuildingId: 21,
            spawnIndex: 1,
            accentIndex: 8,
            currentEdgeId: 5);
        Car repeatedFirst = CarSpawnTraits.Create(
            seed: 12345,
            residenceBuildingId: 10,
            workplaceBuildingId: 20,
            spawnIndex: 0,
            accentIndex: 7,
            currentEdgeId: 4);

        Assert.InRange(first.PreferredCruiseMultiplier, 0.92f, 1.08f);
        Assert.InRange(first.AccelerationMultiplier, 0.90f, 1.10f);
        Assert.InRange(first.ComfortGapMultiplier, 0.90f, 1.10f);

        Assert.InRange(second.PreferredCruiseMultiplier, 0.92f, 1.08f);
        Assert.InRange(second.AccelerationMultiplier, 0.90f, 1.10f);
        Assert.InRange(second.ComfortGapMultiplier, 0.90f, 1.10f);

        Assert.Equal(first.PreferredCruiseMultiplier, repeatedFirst.PreferredCruiseMultiplier);
        Assert.Equal(first.AccelerationMultiplier, repeatedFirst.AccelerationMultiplier);
        Assert.Equal(first.ComfortGapMultiplier, repeatedFirst.ComfortGapMultiplier);

        Assert.NotEqual(first.PreferredCruiseMultiplier, second.PreferredCruiseMultiplier);
        Assert.NotEqual(first.AccelerationMultiplier, second.AccelerationMultiplier);
        Assert.NotEqual(first.ComfortGapMultiplier, second.ComfortGapMultiplier);
    }
}
