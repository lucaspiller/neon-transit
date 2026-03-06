namespace NeonTransit.Simulation;

public static class TrafficIntersectionCautionModel
{
    private const float ApproachThreshold = 0.7f;
    private const float ApproachSpeedFactor = 0.45f;

    public static float GetApproachSpeedLimit(RoadGraph graph, RoadGraph.Edge edge, float progressAlongEdge)
    {
        if (progressAlongEdge < ApproachThreshold || !graph.RequiresApproachCaution(edge.ToNodeId))
        {
            return edge.SpeedLimit;
        }

        return edge.SpeedLimit * ApproachSpeedFactor;
    }
}
