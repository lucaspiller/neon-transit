using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficLightRenderer
{
    private readonly List<(MeshInstance3D mesh, int nodeId)> _lights = new();
    private static readonly SphereMesh LightMesh = new() { Radius = 0.3f, Height = 0.6f };

    private static readonly StandardMaterial3D RedMaterial = NeonMaterials.TrafficLight(false);
    private static readonly StandardMaterial3D GreenMaterial = NeonMaterials.TrafficLight(true);

    public Node3D CreateVisuals(RoadGraph graph)
    {
        _lights.Clear();
        var root = new Node3D { Name = "TrafficLights" };

        for (int i = 0; i < graph.Nodes.Count; i++)
        {
            RoadGraph.Node node = graph.Nodes[i];
            if (!node.HasTrafficLight)
            {
                continue;
            }

            var mesh = new MeshInstance3D
            {
                Mesh = LightMesh,
                Position = node.Position + Vector3.Up * 2.5f,
            };
            root.AddChild(mesh);
            _lights.Add((mesh, node.Id));
        }

        return root;
    }

    public void Update(TrafficLightController controller)
    {
        foreach (var (mesh, nodeId) in _lights)
        {
            if (controller.Lights.TryGetValue(nodeId, out TrafficLightController.LightState state))
            {
                mesh.MaterialOverride = state.GreenGroup == 0 ? GreenMaterial : RedMaterial;
            }
        }
    }
}
