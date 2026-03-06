namespace NeonTransit.Simulation;

public static class TrafficLaneChangeModel
{
    public const float MinimumGapToConsiderPassing = 4.0f;
    public const float MinimumMergeBackDistance = 12.0f;

    public static bool CanStartPass(
        RoadGraph.Edge edge,
        int laneIndex,
        float gapToLead,
        float remainingDistanceBeforeConflict,
        bool adjacentLaneClear)
    {
        if (!edge.OvertakingAllowed || edge.Class != RoadGraph.RoadClass.Medium)
        {
            return false;
        }

        if (edge.LanesPerDirection < 2 || laneIndex != 0)
        {
            return false;
        }

        if (!adjacentLaneClear || gapToLead >= MinimumGapToConsiderPassing)
        {
            return false;
        }

        return remainingDistanceBeforeConflict >= MinimumMergeBackDistance;
    }

    public static bool ShouldMergeBack(
        int laneIndex,
        bool returnLaneClear,
        float remainingDistanceBeforeConflict)
    {
        if (laneIndex <= 0 || !returnLaneClear)
        {
            return false;
        }

        return remainingDistanceBeforeConflict <= MinimumMergeBackDistance || returnLaneClear;
    }
}
