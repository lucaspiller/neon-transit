using Arch.Core;
using Arch.Core.Extensions;
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class MovementSystem
{
    private readonly SimulationManager _sim;
    private const float WalkSpeed = 1.4f;
    private const float ArrivalThreshold = 1.0f;
    private const float WaypointThreshold = 0.25f;
    private const float CarExitPause = 1.75f;

    public MovementSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void Tick(float dt)
    {
        MoveWalkers(dt);
        ProcessCarExits(dt);
        CleanupArrivals();
    }

    private void MoveWalkers(float dt)
    {
        var query = new QueryDescription().WithAll<Person, Route, SimPosition, SimVelocity>().WithNone<Car>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref Route route, ref SimPosition position, ref SimVelocity velocity) =>
        {
            if (route.Mode != TravelMode.Walking)
            {
                return;
            }

            if (route.Waypoints.Count == 0)
            {
                MoveTowardsTarget(ref route, ref position, ref velocity, route.DestinationPosition, dt, ArrivalThreshold);
                return;
            }

            float remainingDistance = WalkSpeed * dt;
            velocity.Value = Vector3.Zero;

            while (route.CurrentWaypointIndex < route.Waypoints.Count && remainingDistance > 0.0f)
            {
                Vector3 target = route.Waypoints[route.CurrentWaypointIndex];
                Vector3 toTarget = target - position.Value;
                float distance = toTarget.Length();

                if (distance <= WaypointThreshold)
                {
                    position.Value = target;
                    route.CurrentWaypointIndex++;
                    continue;
                }

                Vector3 direction = toTarget / distance;
                float step = Mathf.Min(remainingDistance, distance);
                position.Value += direction * step;
                velocity.Value = direction * WalkSpeed;
                remainingDistance -= step;

                if (step >= distance - WaypointThreshold)
                {
                    position.Value = target;
                    route.CurrentWaypointIndex++;
                }
                else
                {
                    break;
                }
            }

            if (route.CurrentWaypointIndex >= route.Waypoints.Count)
            {
                position.Value = route.DestinationPosition;
                velocity.Value = Vector3.Zero;
                route.CurrentEdgeIndex = route.EdgeIds.Count;
            }
        });
    }

    private void CleanupArrivals()
    {
        var query = new QueryDescription().WithAll<Person, Route, SimPosition>();
        var arrived = new List<Entity>();

        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref Route route, ref SimPosition position) =>
        {
            bool completedWalk = route.Mode == TravelMode.Walking && position.Value.DistanceTo(route.DestinationPosition) <= ArrivalThreshold;
            bool completedDrive = route.Mode == TravelMode.Driving && route.CurrentEdgeIndex >= route.EdgeIds.Count;

            if (completedWalk)
            {
                arrived.Add(entity);
                return;
            }

            if (completedDrive && entity.Has<Car>() && !entity.Has<CarExit>())
            {
                ref SimVelocity velocity = ref entity.Get<SimVelocity>();
                ref Car car = ref entity.Get<Car>();
                velocity.Value = Vector3.Zero;
                car.Speed = 0.0f;
                entity.Add(new CarExit
                {
                    RemainingTime = CarExitPause,
                });
            }
        });

        foreach (Entity entity in arrived)
        {
            ref Person person = ref entity.Get<Person>();
            ref SimPosition position = ref entity.Get<SimPosition>();
            ref SimVelocity velocity = ref entity.Get<SimVelocity>();
            Route route = entity.Get<Route>();

            switch (person.Activity)
            {
                case ActivityState.CommutingToWork:
                    person.Activity = ActivityState.AtWork;
                    position.Value = _sim.Buildings.All[person.WorkplaceBuildingId].Position;
                    break;
                case ActivityState.CommutingToLeisure:
                    person.Activity = ActivityState.AtLeisure;
                    position.Value = route.DestinationPosition;
                    break;
                case ActivityState.CommutingHome:
                    person.Activity = ActivityState.AtHome;
                    position.Value = _sim.Buildings.All[person.ResidenceBuildingId].Position;
                    break;
            }

            person.ActivityStartTime = _sim.SimTime;
            velocity.Value = Vector3.Zero;

            entity.Remove<Route>();
        }
    }

    private void ProcessCarExits(float dt)
    {
        var query = new QueryDescription().WithAll<Car, CarExit, Route, SimPosition, SimVelocity>();
        var readyToExit = new List<Entity>();

        _sim.EcsWorld.Query(in query, (Entity entity, ref Car car, ref CarExit exit, ref Route route, ref SimPosition position, ref SimVelocity velocity) =>
        {
            if (route.Mode != TravelMode.Driving || route.CurrentEdgeIndex < route.EdgeIds.Count)
            {
                return;
            }

            car.Speed = 0.0f;
            velocity.Value = Vector3.Zero;
            exit.RemainingTime -= dt;

            if (exit.RemainingTime <= 0.0f)
            {
                readyToExit.Add(entity);
            }
        });

        foreach (Entity entity in readyToExit)
        {
            ref Route route = ref entity.Get<Route>();
            ref SimPosition position = ref entity.Get<SimPosition>();
            ref SimVelocity velocity = ref entity.Get<SimVelocity>();
            velocity.Value = Vector3.Zero;
            route.Mode = TravelMode.Walking;
            route.EdgeIds.Clear();
            route.Waypoints = BuildExitWalkWaypoints(position.Value, route.DestinationBuildingId);
            route.CurrentEdgeIndex = 0;
            route.CurrentWaypointIndex = 0;
            route.ProgressAlongEdge = 0.0f;
            entity.Remove<CarExit>();
            entity.Remove<Car>();
        }
    }

    private List<Vector3> BuildExitWalkWaypoints(Vector3 currentPosition, int destinationBuildingId)
    {
        int startNodeId = _sim.PedestrianGraph.NearestNode(
            currentPosition,
            node => node.Kind == PedestrianNodeKind.Sidewalk);
        int destinationNodeId = _sim.Buildings.All[destinationBuildingId].PedestrianNodeId;

        if (startNodeId < 0 || destinationNodeId < 0)
        {
            return new List<Vector3> { _sim.Buildings.All[destinationBuildingId].Position };
        }

        List<int> path = Pathfinder.FindPath(_sim.PedestrianGraph, startNodeId, destinationNodeId);
        if (path.Count == 0)
        {
            return new List<Vector3> { _sim.Buildings.All[destinationBuildingId].Position };
        }

        return Pathfinder.ToWaypointPositions(_sim.PedestrianGraph, path);
    }

    private void MoveTowardsTarget(
        ref Route route,
        ref SimPosition position,
        ref SimVelocity velocity,
        Vector3 target,
        float dt,
        float threshold)
    {
        Vector3 toTarget = target - position.Value;
        float distance = toTarget.Length();

        if (distance <= threshold)
        {
            position.Value = target;
            velocity.Value = Vector3.Zero;
            route.CurrentEdgeIndex = route.EdgeIds.Count;
            return;
        }

        Vector3 direction = toTarget / distance;
        float step = Mathf.Min(WalkSpeed * dt, distance);
        position.Value += direction * step;
        velocity.Value = direction * WalkSpeed;
    }
}
