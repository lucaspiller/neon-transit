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

    public MovementSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void Tick(float dt)
    {
        MoveWalkers(dt);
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

            Vector3 toTarget = route.DestinationPosition - position.Value;
            float distance = toTarget.Length();

            if (distance < ArrivalThreshold)
            {
                position.Value = route.DestinationPosition;
                velocity.Value = Vector3.Zero;
                route.CurrentEdgeIndex = route.EdgeIds.Count;
                return;
            }

            Vector3 direction = toTarget.Normalized();
            velocity.Value = direction * WalkSpeed;
            position.Value += velocity.Value * dt;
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

            if (completedWalk || completedDrive)
            {
                arrived.Add(entity);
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

            if (entity.Has<Car>())
            {
                entity.Remove<Car>();
            }

            entity.Remove<Route>();
        }
    }
}
