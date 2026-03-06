using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class PedestrianAccessRulesTests
{
    [Theory]
    [InlineData(5f, true)]
    [InlineData(20f, true)]
    [InlineData(20.01f, false)]
    public void BuildingAccessDistance_UsesConfiguredCap(float distance, bool expected)
    {
        Assert.Equal(expected, PedestrianAccessRules.IsWithinBuildingAccessDistance(distance));
    }
}
