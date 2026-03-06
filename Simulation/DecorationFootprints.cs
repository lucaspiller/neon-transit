namespace NeonTransit.Simulation;

public static class DecorationFootprints
{
    public static float TreePlacementSize(float citySize, float terrainFootprintScale)
    {
        return citySize * terrainFootprintScale;
    }
}
