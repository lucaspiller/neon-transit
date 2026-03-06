using Arch.Core;
using Arch.Core.Extensions;
using Godot;

namespace NeonTransit.Simulation;

public partial class SimulationManager : Node3D
{
    private const float FixedSimulationStep = 1.0f / 60.0f;

    public World EcsWorld { get; private set; } = null!;
    public RoadGraph Graph { get; private set; } = null!;
    public PedestrianGraph PedestrianGraph { get; private set; } = null!;
    public BuildingRegistry Buildings { get; private set; } = null!;
    public float SimTime { get; private set; }
    public float TotalSimTime { get; private set; }
    public float TimeScale { get; set; } = 1.0f;
    public bool Paused { get; set; }
    public float[] Congestion { get; private set; } = System.Array.Empty<float>();

    public Node3D PeopleVisuals { get; private set; } = null!;
    public Node3D CarVisuals { get; private set; } = null!;

    public TrafficSystem TrafficSystem { get; private set; } = null!;
    public RenderSyncSystem RenderSyncSystem { get; private set; } = null!;

    private ScheduleSystem _scheduleSystem = null!;
    private ModeChoiceSystem _modeChoiceSystem = null!;
    private CarSpawnSystem _carSpawnSystem = null!;
    private MovementSystem _movementSystem = null!;
    private TrafficLightRenderer _trafficLightRenderer = null!;
    private CongestionOverlay _congestionOverlay = null!;
    private MeshInstance3D _selectedRouteVisual = null!;
    private Entity _selectedPerson;
    private bool _hasSelectedPerson;
    private float _simulationAccumulator;

    public const float DayLength = 600f;
    public const float MorningStart = 0f;
    public const float WorkStart = 60f;
    public const float LunchStart = 270f;
    public const float EveningStart = 420f;
    public const float NightStart = 540f;

    public void Init(RoadGraph graph, PedestrianGraph pedestrianGraph, BuildingRegistry buildings, uint seed)
    {
        Graph = graph;
        PedestrianGraph = pedestrianGraph;
        Buildings = buildings;
        EcsWorld = World.Create();
        Congestion = new float[graph.Edges.Count];
        for (int i = 0; i < Congestion.Length; i++)
        {
            Congestion[i] = 1.0f;
        }

        PeopleVisuals = new Node3D { Name = "PeopleVisuals" };
        AddChild(PeopleVisuals);

        CarVisuals = new Node3D { Name = "CarVisuals" };
        AddChild(CarVisuals);

        PopulationSpawner.Spawn(EcsWorld, buildings, seed);

        _scheduleSystem = new ScheduleSystem(this, seed);
        _modeChoiceSystem = new ModeChoiceSystem(this);
        _carSpawnSystem = new CarSpawnSystem(this, seed);
        TrafficSystem = new TrafficSystem(this);
        _movementSystem = new MovementSystem(this);
        RenderSyncSystem = new RenderSyncSystem(this);
        TrafficSystem.InitLights(seed);
        _trafficLightRenderer = new TrafficLightRenderer();
        AddChild(_trafficLightRenderer.CreateVisuals(graph));
        _congestionOverlay = new CongestionOverlay();
        AddChild(_congestionOverlay.CreateOverlay(graph));
        _selectedRouteVisual = new MeshInstance3D
        {
            Name = "SelectedRoute",
            MaterialOverride = NeonMaterials.RouteHighlight(),
        };
        AddChild(_selectedRouteVisual);
    }

    public override void _Process(double delta)
    {
        if (Paused)
        {
            return;
        }

        _simulationAccumulator += (float)delta * TimeScale;
        while (_simulationAccumulator >= FixedSimulationStep)
        {
            AdvanceSimulation(FixedSimulationStep);
            _simulationAccumulator -= FixedSimulationStep;
        }
    }

    private void AdvanceSimulation(float dt)
    {
        TotalSimTime += dt;
        SimTime += dt;
        if (SimTime >= DayLength)
        {
            SimTime -= DayLength;
        }

        _scheduleSystem.Tick(dt);
        _modeChoiceSystem.Tick(dt);
        _carSpawnSystem.Tick(dt);
        TrafficSystem.Tick(dt);
        _movementSystem.Tick(dt);
        RenderSyncSystem.Tick(dt);
        _trafficLightRenderer.Update(TrafficSystem.Lights, Graph);
        _congestionOverlay.Update(Congestion);
        UpdateSelectedRouteVisual();
    }

    public DayPeriod CurrentPeriod()
    {
        if (SimTime < WorkStart) return DayPeriod.Morning;
        if (SimTime < LunchStart) return DayPeriod.Work;
        if (SimTime < EveningStart) return DayPeriod.Lunch;
        if (SimTime < NightStart) return DayPeriod.Evening;
        return DayPeriod.Night;
    }

    public (int totalPeople, int driving, int walking, int stationary) GetPopulationStats()
    {
        int total = 0;
        int driving = 0;
        int walking = 0;
        int stationary = 0;

        var query = new QueryDescription().WithAll<Person>();
        EcsWorld.Query(in query, (ref Person person) =>
        {
            total++;
            switch (person.Activity)
            {
                case ActivityState.CommutingToWork:
                case ActivityState.CommutingToLeisure:
                case ActivityState.CommutingHome:
                    break;
            }
        });

        var drivingQuery = new QueryDescription().WithAll<Person, Car>();
        EcsWorld.Query(in drivingQuery, (ref Person person, ref Car car) =>
        {
            driving++;
        });

        var walkingQuery = new QueryDescription().WithAll<Person, Route>().WithNone<Car>();
        EcsWorld.Query(in walkingQuery, (ref Person person, ref Route route) =>
        {
            if (route.Mode == TravelMode.Walking)
            {
                walking++;
            }
        });

        stationary = total - driving - walking;
        return (total, driving, walking, stationary);
    }

    public bool TrySelectPersonCollider(Node collider)
    {
        if (RenderSyncSystem.TryGetEntityForCollider(collider, out Entity entity) && entity.Has<Person>())
        {
            _selectedPerson = entity;
            _hasSelectedPerson = true;
            UpdateSelectedRouteVisual();
            return true;
        }

        ClearSelectedPerson();
        return false;
    }

    public void ClearSelectedPerson()
    {
        _hasSelectedPerson = false;
        _selectedRouteVisual.Mesh = null;
    }

    public bool TryGetSelectedPersonInfo(out PersonDebugInfo info)
    {
        if (!_hasSelectedPerson || !_selectedPerson.Has<Person>())
        {
            info = default;
            return false;
        }

        Person person = _selectedPerson.Get<Person>();
        string destination = "None";
        string mode = "Stationary";

        if (_selectedPerson.Has<Route>())
        {
            Route route = _selectedPerson.Get<Route>();
            destination = route.DestinationBuildingId.ToString();
            mode = route.Mode.ToString();
        }

        info = new PersonDebugInfo(
            person.ResidenceBuildingId,
            person.WorkplaceBuildingId,
            destination,
            person.Activity.ToString(),
            mode);
        return true;
    }

    public void SetCongestionOverlayVisible(bool visible)
    {
        _congestionOverlay.SetVisible(visible);
    }

    private void UpdateSelectedRouteVisual()
    {
        if (!_hasSelectedPerson || !_selectedPerson.Has<Person>() || !_selectedPerson.Has<SimPosition>())
        {
            _selectedRouteVisual.Mesh = null;
            return;
        }

        if (!_selectedPerson.Has<Route>())
        {
            _selectedRouteVisual.Mesh = null;
            return;
        }

        Route route = _selectedPerson.Get<Route>();
        SimPosition position = _selectedPerson.Get<SimPosition>();
        var mesh = new ImmediateMesh();
        mesh.SurfaceBegin(Mesh.PrimitiveType.Lines);

        if (route.EdgeIds.Count == 0 || route.Mode == TravelMode.Walking)
        {
            Vector3 cursor = position.Value + Vector3.Up * 0.2f;
            if (route.Waypoints.Count == 0)
            {
                mesh.SurfaceAddVertex(cursor);
                mesh.SurfaceAddVertex(route.DestinationPosition + Vector3.Up * 0.2f);
            }
            else
            {
                for (int i = route.CurrentWaypointIndex; i < route.Waypoints.Count; i++)
                {
                    Vector3 target = route.Waypoints[i] + Vector3.Up * 0.2f;
                    mesh.SurfaceAddVertex(cursor);
                    mesh.SurfaceAddVertex(target);
                    cursor = target;
                }
            }
        }
        else
        {
            Vector3 cursor = position.Value + Vector3.Up * 0.2f;
            for (int i = route.CurrentEdgeIndex; i < route.EdgeIds.Count; i++)
            {
                RoadGraph.Edge edge = Graph.Edges[route.EdgeIds[i]];
                Vector3 edgeStart = i == route.CurrentEdgeIndex ? cursor : edge.Start + Vector3.Up * 0.2f;
                Vector3 edgeEnd = edge.End + Vector3.Up * 0.2f;
                mesh.SurfaceAddVertex(edgeStart);
                mesh.SurfaceAddVertex(edgeEnd);
                cursor = edgeEnd;
            }
        }

        mesh.SurfaceEnd();
        _selectedRouteVisual.Mesh = mesh;
    }
}

public enum DayPeriod
{
    Morning,
    Work,
    Lunch,
    Evening,
    Night,
}

public readonly record struct PersonDebugInfo(
    int HomeBuildingId,
    int WorkplaceBuildingId,
    string CurrentDestination,
    string Activity,
    string TravelMode);
