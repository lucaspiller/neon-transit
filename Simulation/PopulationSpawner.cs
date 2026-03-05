using Arch.Core;
using Arch.Core.Extensions;
using Arch.Core.Utils;
using Godot;

namespace NeonTransit.Simulation;

public static class PopulationSpawner
{
    private const uint PopulationSeedSalt = 0xB00B;

    public static void Spawn(World world, BuildingRegistry buildings, uint seed)
    {
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ PopulationSeedSalt;

        int targetPopulation = 750;

        if (buildings.Residential.Count == 0 || buildings.Commercial.Count == 0)
        {
            GD.PrintErr("Cannot spawn population: no residential or commercial buildings.");
            return;
        }

        for (int i = 0; i < targetPopulation; i++)
        {
            int residenceId = buildings.Residential[rng.RandiRange(0, buildings.Residential.Count - 1)];
            int workplaceId = buildings.Commercial[rng.RandiRange(0, buildings.Commercial.Count - 1)];
            Vector3 homePosition = buildings.All[residenceId].Position;

            Entity entity = world.Create(Group<Person, SimPosition, SimVelocity>.Types);
            entity.Set(new Person
            {
                ResidenceBuildingId = residenceId,
                WorkplaceBuildingId = workplaceId,
                Activity = ActivityState.AtHome,
                ActivityStartTime = 0.0f,
            });
            entity.Set(new SimPosition { Value = homePosition });
            entity.Set(new SimVelocity { Value = Vector3.Zero });
        }

        GD.Print($"Spawned {targetPopulation} people.");
    }
}
