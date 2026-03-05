using Arch.Core;
using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class RenderSyncSystem
{
    private readonly SimulationManager _sim;

    private readonly List<MeshInstance3D> _personNodes = new();
    private readonly List<Area3D> _personPickers = new();
    private readonly List<CollisionShape3D> _personShapes = new();
    private readonly List<Entity> _personEntities = new();
    private readonly Dictionary<ulong, int> _personPickerToIndex = new();

    private readonly List<MeshInstance3D> _carNodes = new();
    private readonly Dictionary<int, StandardMaterial3D> _carMaterials = new();

    private static readonly StandardMaterial3D MatCommuteWork = MakePersonMat(new Color(0.2f, 0.4f, 1.0f));
    private static readonly StandardMaterial3D MatCommuteLeisure = MakePersonMat(new Color(0.0f, 1.0f, 0.4f));
    private static readonly StandardMaterial3D MatCommuteHome = MakePersonMat(new Color(1.0f, 0.9f, 0.2f));
    private static readonly StandardMaterial3D MatStationary = MakePersonMat(new Color(0.3f, 0.3f, 0.3f));

    private static readonly CapsuleMesh PersonMesh = new() { Radius = 0.2f, Height = 0.5f };
    private static readonly BoxMesh CarMesh = new() { Size = new Vector3(1.0f, 0.6f, 2.0f) };
    private static readonly SphereShape3D PersonPickShape = new() { Radius = 0.35f };

    public RenderSyncSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void Tick(float dt)
    {
        SyncPeople();
        SyncCars();
    }

    public bool TryGetEntityForCollider(Node collider, out Entity entity)
    {
        if (collider is Area3D area && _personPickerToIndex.TryGetValue(area.GetInstanceId(), out int index))
        {
            entity = _personEntities[index];
            return true;
        }

        entity = default;
        return false;
    }

    private void SyncPeople()
    {
        int index = 0;
        var query = new QueryDescription().WithAll<Person, SimPosition>().WithNone<Car>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Person person, ref SimPosition position) =>
        {
            MeshInstance3D node = GetOrCreatePersonNode(index);
            Area3D picker = _personPickers[index];
            CollisionShape3D shape = _personShapes[index];

            node.Position = position.Value + Vector3.Up * 0.25f;
            node.Visible = true;
            picker.CollisionLayer = 1;
            picker.CollisionMask = 1;
            picker.InputRayPickable = true;
            shape.Disabled = false;

            node.MaterialOverride = person.Activity switch
            {
                ActivityState.CommutingToWork => MatCommuteWork,
                ActivityState.CommutingToLeisure => MatCommuteLeisure,
                ActivityState.CommutingHome => MatCommuteHome,
                _ => MatStationary,
            };

            _personEntities[index] = entity;
            index++;
        });

        for (int i = index; i < _personNodes.Count; i++)
        {
            _personNodes[i].Visible = false;
            _personPickers[i].CollisionLayer = 0;
            _personPickers[i].CollisionMask = 0;
            _personShapes[i].Disabled = true;
        }
    }

    private void SyncCars()
    {
        int index = 0;
        var query = new QueryDescription().WithAll<Car, SimPosition>();
        _sim.EcsWorld.Query(in query, (ref Car car, ref SimPosition position) =>
        {
            MeshInstance3D node = GetOrCreateCarNode(index);
            node.Position = position.Value + Vector3.Up * 0.3f;
            node.MaterialOverride = GetCarMaterial(car.AccentIndex);
            node.Visible = true;

            int edgeId = car.CurrentEdgeId;
            if (edgeId >= 0 && edgeId < _sim.Graph.Edges.Count)
            {
                RoadGraph.Edge edge = _sim.Graph.Edges[edgeId];
                Vector3 lookDirection = edge.Direction;
                if (lookDirection.LengthSquared() > 0.001f)
                {
                    node.LookAt(node.Position + lookDirection, Vector3.Up);
                }
            }

            index++;
        });

        for (int i = index; i < _carNodes.Count; i++)
        {
            _carNodes[i].Visible = false;
        }
    }

    private MeshInstance3D GetOrCreatePersonNode(int index)
    {
        while (_personNodes.Count <= index)
        {
            var mesh = new MeshInstance3D { Mesh = PersonMesh };
            var picker = new Area3D
            {
                CollisionLayer = 0,
                CollisionMask = 0,
                InputRayPickable = true,
            };
            var shape = new CollisionShape3D
            {
                Shape = PersonPickShape,
            };

            picker.AddChild(shape);
            mesh.AddChild(picker);

            _sim.PeopleVisuals.AddChild(mesh);
            _personPickerToIndex[picker.GetInstanceId()] = _personNodes.Count;
            _personNodes.Add(mesh);
            _personPickers.Add(picker);
            _personShapes.Add(shape);
            _personEntities.Add(default);
        }

        return _personNodes[index];
    }

    private MeshInstance3D GetOrCreateCarNode(int index)
    {
        while (_carNodes.Count <= index)
        {
            var node = new MeshInstance3D
            {
                Mesh = CarMesh,
            };
            _sim.CarVisuals.AddChild(node);
            _carNodes.Add(node);
        }

        return _carNodes[index];
    }

    private static StandardMaterial3D MakePersonMat(Color color)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = color,
            EmissionEnabled = true,
            Emission = color,
            EmissionEnergyMultiplier = 1.5f,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };
    }

    private StandardMaterial3D GetCarMaterial(int accentIndex)
    {
        if (!_carMaterials.TryGetValue(accentIndex, out StandardMaterial3D? material))
        {
            Color accent = NeonMaterials.PaletteColor(accentIndex);
            material = NeonMaterials.BuildingEdge(accent);
            _carMaterials[accentIndex] = material;
        }

        return material;
    }
}
