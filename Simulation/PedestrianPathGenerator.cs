using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianPathGenerator
{
    public static Node3D Render(PedestrianGraph graph)
    {
        var root = new Node3D { Name = "PedestrianPaths" };
        var rendered = new HashSet<(int, int, PedestrianEdgeKind)>();

        foreach (PedestrianGraph.Edge edge in graph.Edges)
        {
            int a = Mathf.Min(edge.FromNodeId, edge.ToNodeId);
            int b = Mathf.Max(edge.FromNodeId, edge.ToNodeId);
            if (!rendered.Add((a, b, edge.Kind)))
            {
                continue;
            }

            Vector3 start = graph.Nodes[edge.FromNodeId].Position;
            Vector3 end = graph.Nodes[edge.ToNodeId].Position;
            root.AddChild(CreateStrip(start, end, edge.Kind));
        }

        return root;
    }

    private static MeshInstance3D CreateStrip(Vector3 start, Vector3 end, PedestrianEdgeKind kind)
    {
        var surfaceTool = new SurfaceTool();
        surfaceTool.Begin(Mesh.PrimitiveType.Triangles);

        Vector3 segment = end - start;
        Vector3 direction = segment.LengthSquared() > 0.0001f ? segment.Normalized() : Vector3.Right;
        Vector3 perpendicular = new Vector3(-direction.Z, 0, direction.X);
        float halfWidth = kind switch
        {
            PedestrianEdgeKind.Sidewalk => 0.22f,
            PedestrianEdgeKind.Crossing => 0.28f,
            _ => 0.16f,
        };
        float elevation = kind switch
        {
            PedestrianEdgeKind.Sidewalk => 0.02f,
            PedestrianEdgeKind.Crossing => 0.03f,
            _ => 0.01f,
        };

        Vector3 a = start + perpendicular * halfWidth + Vector3.Up * elevation;
        Vector3 b = start - perpendicular * halfWidth + Vector3.Up * elevation;
        Vector3 c = end - perpendicular * halfWidth + Vector3.Up * elevation;
        Vector3 d = end + perpendicular * halfWidth + Vector3.Up * elevation;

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

        StandardMaterial3D material = NeonMaterials.PedestrianPath(kind);

        surfaceTool.SetMaterial(material);
        return new MeshInstance3D
        {
            Mesh = surfaceTool.Commit(),
            MaterialOverride = material,
        };
    }
}
