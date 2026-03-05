using Arch.Core;
using Arch.Core.Extensions;
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class ModeChoiceSystem
{
    private readonly SimulationManager _sim;

    public ModeChoiceSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void Tick(float dt)
    {
        var query = new QueryDescription().WithAll<Person, TravelIntent, SimPosition>().WithNone<Route>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref TravelIntent intent, ref SimPosition position) =>
        {
            if (_sim.TotalSimTime < intent.EarliestDepartureTime)
            {
                return;
            }

            List<int> walkPath = Pathfinder.FindPath(
                _sim.PedestrianGraph,
                intent.OriginPedestrianNodeId,
                intent.DestinationPedestrianNodeId);
            float walkTime = walkPath.Count > 0
                ? Pathfinder.EstimateWalkTime(_sim.PedestrianGraph, walkPath)
                : float.MaxValue;

            List<int> drivePath = Pathfinder.FindPath(
                _sim.Graph,
                intent.OriginNodeId,
                intent.DestinationNodeId,
                _sim.Congestion);

            float driveTime = drivePath.Count > 0
                ? Pathfinder.EstimateTime(_sim.Graph, drivePath, _sim.Congestion)
                : float.MaxValue;

            TravelMode mode;
            List<int> routeEdges;

            if (walkTime <= driveTime || drivePath.Count == 0)
            {
                mode = TravelMode.Walking;
                routeEdges = new List<int>();
            }
            else
            {
                mode = TravelMode.Driving;
                routeEdges = drivePath;
            }

            entity.Remove<TravelIntent>();
            entity.Add(new Route
            {
                EdgeIds = routeEdges,
                Waypoints = mode == TravelMode.Walking
                    ? Pathfinder.ToWaypointPositions(_sim.PedestrianGraph, walkPath)
                    : new List<Vector3>(),
                CurrentEdgeIndex = 0,
                CurrentWaypointIndex = 0,
                ProgressAlongEdge = 0.0f,
                Mode = mode,
                DestinationBuildingId = intent.DestinationBuildingId,
                DestinationPosition = _sim.Buildings.All[intent.DestinationBuildingId].Position,
            });
        });
    }
}
