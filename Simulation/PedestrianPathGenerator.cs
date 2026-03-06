using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class PedestrianPathGenerator
{
    public static Node3D Render(PedestrianGraph graph)
    {
        var root = new Node3D { Name = "PedestrianPaths" };
        var rendered = new HashSet<(int, int, PedestrianEdgeKind)>();
        var tools = new Dictionary<PedestrianEdgeKind, SurfaceTool>();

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
            AddStrip(GetOrCreateTool(tools, edge.Kind), start, end, edge.Kind);
        }

        foreach (var (kind, tool) in tools)
        {
            StandardMaterial3D material = NeonMaterials.PedestrianPath(kind);
            tool.SetMaterial(material);
            root.AddChild(new MeshInstance3D
            {
                Name = kind.ToString(),
                Mesh = tool.Commit(),
                MaterialOverride = material,
            });
        }

        return root;
    }

    private static SurfaceTool GetOrCreateTool(
        Dictionary<PedestrianEdgeKind, SurfaceTool> tools,
        PedestrianEdgeKind kind)
    {
        if (!tools.TryGetValue(kind, out SurfaceTool? tool))
        {
            tool = new SurfaceTool();
            tool.Begin(Mesh.PrimitiveType.Triangles);
            tools[kind] = tool;
        }

        return tool;
    }

    private static void AddStrip(SurfaceTool surfaceTool, Vector3 start, Vector3 end, PedestrianEdgeKind kind)
    {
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
            PedestrianEdgeKind.Sidewalk => SceneElevations.SidewalkMeshLift,
            PedestrianEdgeKind.Crossing => SceneElevations.CrossingMeshLift,
            _ => SceneElevations.BuildingAccessMeshLift,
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
    }
}
