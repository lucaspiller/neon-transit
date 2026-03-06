using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class SceneElevationsTests
{
    [Fact]
    public void RoadAndVehicleClearancesStayAboveLegacyLift()
    {
        Assert.True(SceneElevations.RoadSurfaceClearance > 0.28f);
        Assert.True(SceneElevations.CarVisualLift > 0.30f);
    }

    [Fact]
    public void SidewalkAndPeopleStayAboveRoadSurface()
    {
        Assert.True(SceneElevations.SidewalkBaseClearance >= SceneElevations.RoadSurfaceClearance);
        Assert.True(SceneElevations.PersonVisualLift > 0.25f);
    }
}
