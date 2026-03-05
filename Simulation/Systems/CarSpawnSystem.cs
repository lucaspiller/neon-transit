using Arch.Core;
using Arch.Core.Extensions;

namespace NeonTransit.Simulation;

public class CarSpawnSystem
{
    private readonly SimulationManager _sim;

    public CarSpawnSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void Tick(float dt)
    {
        var spawnQuery = new QueryDescription().WithAll<Person, Route, SimPosition>().WithNone<Car>();
        _sim.EcsWorld.Query(in spawnQuery, (Entity entity, ref Person person, ref Route route, ref SimPosition position) =>
        {
            if (route.Mode != TravelMode.Driving || route.EdgeIds.Count == 0)
            {
                return;
            }

            var firstEdge = _sim.Graph.Edges[route.EdgeIds[0]];
            entity.Add(new Car
            {
                LaneIndex = 0,
                CurrentEdgeId = firstEdge.Id,
                Speed = 0.0f,
            });
        });
    }
}
