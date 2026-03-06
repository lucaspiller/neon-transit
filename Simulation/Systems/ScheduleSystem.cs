using Arch.Core;
using Arch.Core.Extensions;
using Godot;

namespace NeonTransit.Simulation;

public class ScheduleSystem
{
    private const uint ScheduleSeedSalt = 0x5C4EED01;
    private readonly SimulationManager _sim;
    private const float MorningDepartureWindow = 50.0f;
    private const float LunchDepartureWindow = 20.0f;
    private const float EveningDepartureWindow = 30.0f;
    private const float NightDepartureWindow = 25.0f;
    private DayPeriod _lastPeriod;
    private bool _initialized;
    private readonly RandomNumberGenerator _rng = new();

    public ScheduleSystem(SimulationManager sim, uint seed)
    {
        _sim = sim;
        _lastPeriod = sim.CurrentPeriod();
        _rng.Seed = seed ^ ScheduleSeedSalt;
    }

    public void Tick(float dt)
    {
        DayPeriod period = _sim.CurrentPeriod();
        bool shouldDispatch;

        if (!_initialized)
        {
            _initialized = true;
            shouldDispatch = period == DayPeriod.Morning;
        }
        else
        {
            shouldDispatch = period != _lastPeriod;
        }

        if (!shouldDispatch)
        {
            _lastPeriod = period;
            return;
        }

        _lastPeriod = period;

        var query = new QueryDescription().WithAll<Person, SimPosition>().WithNone<Route, TravelIntent>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref SimPosition position) =>
        {
            switch (period)
            {
                case DayPeriod.Morning:
                    if (person.Activity == ActivityState.AtHome)
                    {
                        person.Activity = ActivityState.CommutingToWork;
                        AddTravelIntent(entity, person.ResidenceBuildingId, person.WorkplaceBuildingId);
                    }
                    break;

                case DayPeriod.Lunch:
                    if (person.Activity == ActivityState.AtWork && _rng.Randf() < 0.3f)
                    {
                        int leisureId = PickRandomLeisure();
                        if (leisureId >= 0)
                        {
                            person.Activity = ActivityState.CommutingToLeisure;
                            AddTravelIntent(entity, person.WorkplaceBuildingId, leisureId);
                        }
                    }
                    break;

                case DayPeriod.Evening:
                    if (person.Activity == ActivityState.AtWork || person.Activity == ActivityState.AtLeisure)
                    {
                        if (_rng.Randf() < 0.4f && _sim.Buildings.Leisure.Count > 0)
                        {
                            int leisureId = PickRandomLeisure();
                            int fromBuildingId = FindNearestBuildingId(position.Value);
                            if (leisureId >= 0 && fromBuildingId >= 0)
                            {
                                person.Activity = ActivityState.CommutingToLeisure;
                                AddTravelIntent(entity, fromBuildingId, leisureId);
                            }
                        }
                        else
                        {
                            person.Activity = ActivityState.CommutingHome;
                            int fromBuildingId = FindNearestBuildingId(position.Value);
                            if (fromBuildingId >= 0)
                            {
                                AddTravelIntent(entity, fromBuildingId, person.ResidenceBuildingId);
                            }
                        }
                    }
                    break;

                case DayPeriod.Night:
                    if (person.Activity != ActivityState.AtHome && person.Activity != ActivityState.CommutingHome)
                    {
                        person.Activity = ActivityState.CommutingHome;
                        int fromBuildingId = FindNearestBuildingId(position.Value);
                        if (fromBuildingId >= 0)
                        {
                            AddTravelIntent(entity, fromBuildingId, person.ResidenceBuildingId);
                        }
                    }
                    break;
            }

            if (period == DayPeriod.Morning && _rng.Randf() < 0.01f)
            {
                if (_rng.Randf() < 0.5f && _sim.Buildings.Residential.Count > 1)
                {
                    person.ResidenceBuildingId =
                        _sim.Buildings.Residential[_rng.RandiRange(0, _sim.Buildings.Residential.Count - 1)];
                }
                else if (_sim.Buildings.Commercial.Count > 1)
                {
                    person.WorkplaceBuildingId =
                        _sim.Buildings.Commercial[_rng.RandiRange(0, _sim.Buildings.Commercial.Count - 1)];
                }
            }
        });
    }

    private void AddTravelIntent(Entity entity, int fromBuildingId, int toBuildingId)
    {
        BuildingInfo fromBuilding = _sim.Buildings.All[fromBuildingId];
        BuildingInfo toBuilding = _sim.Buildings.All[toBuildingId];
        DayPeriod period = _sim.CurrentPeriod();
        var intent = new TravelIntent
        {
            OriginBuildingId = fromBuildingId,
            DestinationBuildingId = toBuildingId,
            OriginNodeId = fromBuilding.NearestNodeId,
            DestinationNodeId = toBuilding.NearestNodeId,
            OriginPedestrianNodeId = fromBuilding.PedestrianNodeId,
            DestinationPedestrianNodeId = toBuilding.PedestrianNodeId,
            EarliestDepartureTime = _sim.TotalSimTime + RandomDepartureDelay(period),
        };

        if (entity.Has<TravelIntent>())
        {
            entity.Set(intent);
        }
        else
        {
            entity.Add(intent);
        }
    }

    private int PickRandomLeisure()
    {
        if (_sim.Buildings.Leisure.Count == 0)
        {
            return -1;
        }

        return _sim.Buildings.Leisure[_rng.RandiRange(0, _sim.Buildings.Leisure.Count - 1)];
    }

    private int FindNearestBuildingId(Vector3 position)
    {
        int bestId = -1;
        float bestDistance = float.MaxValue;
        for (int i = 0; i < _sim.Buildings.All.Count; i++)
        {
            float distance = _sim.Buildings.All[i].Position.DistanceSquaredTo(position);
            if (distance < bestDistance)
            {
                bestDistance = distance;
                bestId = i;
            }
        }

        return bestId;
    }

    private float RandomDepartureDelay(DayPeriod period)
    {
        return period switch
        {
            DayPeriod.Morning => _rng.RandfRange(0.0f, MorningDepartureWindow),
            DayPeriod.Lunch => _rng.RandfRange(0.0f, LunchDepartureWindow),
            DayPeriod.Evening => _rng.RandfRange(0.0f, EveningDepartureWindow),
            DayPeriod.Night => _rng.RandfRange(0.0f, NightDepartureWindow),
            _ => 0.0f,
        };
    }
}
