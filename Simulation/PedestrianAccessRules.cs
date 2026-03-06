namespace NeonTransit.Simulation;

public static class PedestrianAccessRules
{
    public const float MaxBuildingAccessDistance = 20f;

    public static bool IsWithinBuildingAccessDistance(float distance)
    {
        return distance <= MaxBuildingAccessDistance;
    }
}
