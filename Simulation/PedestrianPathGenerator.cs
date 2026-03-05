using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianPathGenerator
{
    public struct PedestrianPath
    {
        public Vector3 Start;
        public Vector3 End;
    }

    /// <summary>
    /// Generate pedestrian connector paths between buildings and the nearest road node.
    /// </summary>
    public static List<PedestrianPath> Generate(BuildingRegistry buildings, RoadGraph graph)
    {
        var paths = new List<PedestrianPath>();

        foreach (var building in buildings.All)
        {
            int nearestNode = building.NearestNodeId;
            var nodePos = graph.Nodes[nearestNode].Position;
            float distance = building.Position.DistanceTo(nodePos);

            if (distance < 0.5f)
            {
                continue;
            }

            paths.Add(new PedestrianPath
            {
                Start = building.Position,
                End = nodePos,
            });
        }

        return paths;
    }

    /// <summary>
    /// Render pedestrian paths as faint emissive strips on the ground.
    /// </summary>
    public static Node3D Render(List<PedestrianPath> paths)
    {
        var root = new Node3D { Name = "PedestrianPaths" };
        var material = new StandardMaterial3D
        {
            AlbedoColor = new Color(0.0f, 0.5f, 0.8f, 0.3f),
            EmissionEnabled = true,
            Emission = new Color(0.0f, 0.4f, 0.7f),
            EmissionEnergyMultiplier = 0.8f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };

        foreach (var path in paths)
        {
            var surfaceTool = new SurfaceTool();
            surfaceTool.Begin(Mesh.PrimitiveType.Triangles);

            var direction = (path.End - path.Start).Normalized();
            var perpendicular = new Vector3(-direction.Z, 0, direction.X);
            float halfWidth = 0.15f;
            float elevation = 0.12f;

            var a = path.Start + perpendicular * halfWidth + Vector3.Up * elevation;
            var b = path.Start - perpendicular * halfWidth + Vector3.Up * elevation;
            var c = path.End - perpendicular * halfWidth + Vector3.Up * elevation;
            var d = path.End + perpendicular * halfWidth + Vector3.Up * elevation;

            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(a);
            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(b);
            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(c);

            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(a);
            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(c);
            surfaceTool.SetNormal(Vector3.Up);
            surfaceTool.AddVertex(d);

            surfaceTool.SetMaterial(material);
            root.AddChild(new MeshInstance3D { Mesh = surfaceTool.Commit() });
        }

        return root;
    }
}
