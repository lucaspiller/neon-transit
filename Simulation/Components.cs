using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum ActivityState
{
    AtHome,
    CommutingToWork,
    AtWork,
    CommutingToLeisure,
    AtLeisure,
    CommutingHome,
}

public enum TravelMode
{
    Walking,
    Driving,
}

public struct Person
{
    public int ResidenceBuildingId;
    public int WorkplaceBuildingId;
    public ActivityState Activity;
    public float ActivityStartTime;
}

public struct TravelIntent
{
    public int DestinationBuildingId;
    public int OriginBuildingId;
    public int OriginNodeId;
    public int DestinationNodeId;
    public int OriginPedestrianNodeId;
    public int DestinationPedestrianNodeId;
    public float EarliestDepartureTime;
}

public struct Route
{
    public List<int> EdgeIds;
    public List<Vector3> Waypoints;
    public int CurrentEdgeIndex;
    public int CurrentWaypointIndex;
    public float ProgressAlongEdge;
    public TravelMode Mode;
    public int DestinationBuildingId;
    public Vector3 DestinationPosition;
}

public struct Car
{
    public int AccentIndex;
    public int LaneIndex;
    public bool IsPassing;
    public int CurrentEdgeId;
    public float Speed;
    public float PreferredCruiseMultiplier;
    public float AccelerationMultiplier;
    public float ComfortGapMultiplier;
}

public struct CarExit
{
    public float RemainingTime;
}

public struct SimPosition
{
    public Vector3 Value;
}

public struct SimVelocity
{
    public Vector3 Value;
}

public struct RenderLink
{
    public int PoolIndex;
}
