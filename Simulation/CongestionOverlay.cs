using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class CongestionOverlay
{
    private readonly List<MeshInstance3D> _segments = new();
    private Node3D? _root;
    private bool _visible;

    public Node3D CreateOverlay(RoadGraph graph)
    {
        _segments.Clear();
        _root = new Node3D { Name = "CongestionOverlay" };

        for (int i = 0; i < graph.Edges.Count; i += 2)
        {
            RoadGraph.Edge edge = graph.Edges[i];
            var surfaceTool = new SurfaceTool();
            surfaceTool.Begin(Mesh.PrimitiveType.Triangles);

            float halfWidth = 1.0f;
            float elevation = SceneElevations.CongestionOverlayLift;
            Vector3 perpendicular = edge.Perpendicular;

            Vector3 a = edge.Start + perpendicular * halfWidth + Vector3.Up * elevation;
            Vector3 b = edge.Start - perpendicular * halfWidth + Vector3.Up * elevation;
            Vector3 c = edge.End - perpendicular * halfWidth + Vector3.Up * elevation;
            Vector3 d = edge.End + perpendicular * halfWidth + Vector3.Up * elevation;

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

            var material = NeonMaterials.CongestionOverlay();

            surfaceTool.SetMaterial(material);
            var mesh = new MeshInstance3D
            {
                Mesh = surfaceTool.Commit(),
                MaterialOverride = material,
            };

            _root.AddChild(mesh);
            _segments.Add(mesh);
        }

        _root.Visible = false;
        return _root;
    }

    public void SetVisible(bool visible)
    {
        _visible = visible;
        if (_root != null)
        {
            _root.Visible = visible;
        }
    }

    public void Update(float[] congestion)
    {
        if (!_visible)
        {
            return;
        }

        for (int i = 0; i < _segments.Count && i * 2 < congestion.Length; i++)
        {
            float value = congestion[i * 2];
            float t = Mathf.Clamp((value - 1.0f) / 4.0f, 0.0f, 1.0f);

            if (_segments[i].MaterialOverride is StandardMaterial3D material)
            {
                Color tint = NeonMaterials.CoolEdge.Lerp(NeonMaterials.AmberHighlight, t);
                material.AlbedoColor = new Color(tint.R, tint.G, tint.B, Mathf.Lerp(0.10f, 0.24f, t));
                material.Emission = tint;
                material.EmissionEnergyMultiplier = Mathf.Lerp(0.7f, 1.2f, t);
            }
        }
    }
}
