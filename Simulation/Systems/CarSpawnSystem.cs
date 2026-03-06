using Arch.Core;
using Arch.Core.Extensions;

namespace NeonTransit.Simulation;

public class CarSpawnSystem
{
    private const uint CarSpawnSeedSalt = 0xC4A51234;

    private readonly SimulationManager _sim;
    private readonly uint _seed;
    private int _spawnCount;

    public CarSpawnSystem(SimulationManager sim, uint seed)
    {
        _sim = sim;
        _seed = seed ^ CarSpawnSeedSalt;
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
            int accentIndex = (person.ResidenceBuildingId * 397) ^ person.WorkplaceBuildingId;
            entity.Add(CarSpawnTraits.Create(
                _seed,
                person.ResidenceBuildingId,
                person.WorkplaceBuildingId,
                _spawnCount++,
                accentIndex,
                firstEdge.Id));
        });
    }
}
