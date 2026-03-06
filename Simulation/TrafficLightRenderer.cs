using Godot;
using System.Collections.Generic;
using System.Linq;

namespace NeonTransit.Simulation;

public class TrafficLightRenderer
{
    private readonly List<(MeshInstance3D head, int nodeId, int edgeId)> _lights = new();
    private static readonly SphereMesh LightHeadMesh = new() { Radius = 0.18f, Height = 0.36f };
    private static readonly CylinderMesh PoleMesh = new() { TopRadius = 0.05f, BottomRadius = 0.06f, Height = 1.6f };
    private static readonly StandardMaterial3D PoleMaterial = new()
    {
        AlbedoColor = new Color(0.06f, 0.08f, 0.10f),
        ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
    };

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

            foreach (RoadGraph.Edge edge in graph.Edges.Where(edge => edge.ToNodeId == node.Id))
            {
                Vector3 basePosition = edge.End
                    - edge.Direction * 1.25f
                    - edge.Perpendicular * (edge.RenderWidth * 0.32f + 0.28f);

                var signalRoot = new Node3D
                {
                    Position = basePosition,
                };

                var pole = new MeshInstance3D
                {
                    Mesh = PoleMesh,
                    Position = Vector3.Up * 0.8f,
                    MaterialOverride = PoleMaterial,
                };
                signalRoot.AddChild(pole);

                var head = new MeshInstance3D
                {
                    Mesh = LightHeadMesh,
                    Position = Vector3.Up * 1.65f,
                };
                signalRoot.AddChild(head);

                root.AddChild(signalRoot);
                _lights.Add((head, node.Id, edge.Id));
            }
        }

        return root;
    }

    public void Update(TrafficLightController controller, RoadGraph graph)
    {
        foreach (var (head, nodeId, edgeId) in _lights)
        {
            head.MaterialOverride = controller.IsGreen(nodeId, edgeId, graph) ? GreenMaterial : RedMaterial;
        }
    }
}
