using Godot;
using System.Collections.Generic;

namespace NeonTransit;

public static class RoadGenerator
{
    public struct RoadNetwork
    {
        public Node3D RootNode;
        /// <summary>Grid line positions on X axis (vertical roads).</summary>
        public float[] XLines;
        /// <summary>Grid line positions on Z axis (horizontal roads).</summary>
        public float[] ZLines;
        /// <summary>Set of active horizontal segments: (row, colStart, colEnd).</summary>
        public HashSet<(int row, int col)> HorizontalSegments;
        /// <summary>Set of active vertical segments: (col, rowStart, rowEnd).</summary>
        public HashSet<(int col, int row)> VerticalSegments;
    }

    /// <param name="citySize">Total city width/depth.</param>
    /// <param name="gridLines">Number of road lines per axis (including boundary).</param>
    /// <param name="seed">Generation seed.</param>
    /// <param name="noise">Shared noise instance for terrain height sampling.</param>
    /// <param name="heightScale">Terrain height scale for projecting roads onto terrain.</param>
    public static RoadNetwork Generate(float citySize, int gridLines, uint seed, FastNoiseLite noise, float heightScale)
    {
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0x523F;

        float halfSize = citySize / 2.0f;
        float laneWidth = 1.1f;
        float laneGap = 0.25f;      // gap between the two lane strips
        float roadShoulder = 0.5f;
        float roadElevation = 0.28f; // keep the road visibly above the terrain mesh

        // Generate grid line positions with randomized spacing.
        float[] xLines = GenerateGridLines(rng, gridLines, halfSize);
        float[] zLines = GenerateGridLines(rng, gridLines, halfSize);

        // Start with all segments active.
        var hSegments = new HashSet<(int row, int col)>();
        var vSegments = new HashSet<(int col, int row)>();

        for (int row = 0; row < zLines.Length; row++)
            for (int col = 0; col < xLines.Length - 1; col++)
                hSegments.Add((row, col));

        for (int col = 0; col < xLines.Length; col++)
            for (int row = 0; row < zLines.Length - 1; row++)
                vSegments.Add((col, row));

        // Remove ~20% of interior segments for variation.
        // Never remove boundary segments (first/last row/col).
        RemoveInteriorSegments(rng, hSegments, vSegments, xLines.Length, zLines.Length, 0.20f);

        // Build meshes.
        var root = new Node3D { Name = "Roads" };

        var surfaceMat = NeonMaterials.RoadSurface();
        var lineMat = NeonMaterials.RoadCentreLine();

        // Horizontal segments
        foreach (var (row, col) in hSegments)
        {
            float z = zLines[row];
            float x0 = xLines[col];
            float x1 = xLines[col + 1];
            AddRoadSegment(root, new Vector3(x0, 0, z), new Vector3(x1, 0, z),
                laneWidth, laneGap, roadShoulder, roadElevation, noise, heightScale, surfaceMat, lineMat);
        }

        // Vertical segments
        foreach (var (col, row) in vSegments)
        {
            float x = xLines[col];
            float z0 = zLines[row];
            float z1 = zLines[row + 1];
            AddRoadSegment(root, new Vector3(x, 0, z0), new Vector3(x, 0, z1),
                laneWidth, laneGap, roadShoulder, roadElevation, noise, heightScale, surfaceMat, lineMat);
        }

        return new RoadNetwork
        {
            RootNode = root,
            XLines = xLines,
            ZLines = zLines,
            HorizontalSegments = hSegments,
            VerticalSegments = vSegments,
        };
    }

    private static float[] GenerateGridLines(RandomNumberGenerator rng, int count, float halfSize)
    {
        var lines = new float[count];
        lines[0] = -halfSize;
        lines[count - 1] = halfSize;

        // Distribute interior lines with jitter.
        float baseSpacing = (halfSize * 2.0f) / (count - 1);
        for (int i = 1; i < count - 1; i++)
        {
            float nominal = -halfSize + i * baseSpacing;
            float jitter = rng.RandfRange(-baseSpacing * 0.25f, baseSpacing * 0.25f);
            lines[i] = nominal + jitter;
        }

        return lines;
    }

    private static void RemoveInteriorSegments(
        RandomNumberGenerator rng,
        HashSet<(int, int)> hSegs,
        HashSet<(int, int)> vSegs,
        int xCount, int zCount,
        float removeChance)
    {
        // Horizontal: skip first and last row.
        var hToRemove = new List<(int, int)>();
        foreach (var seg in hSegs)
        {
            if (seg.Item1 == 0 || seg.Item1 == zCount - 1) continue;
            if (rng.Randf() < removeChance) hToRemove.Add(seg);
        }
        foreach (var seg in hToRemove) hSegs.Remove(seg);

        // Vertical: skip first and last col.
        var vToRemove = new List<(int, int)>();
        foreach (var seg in vSegs)
        {
            if (seg.Item1 == 0 || seg.Item1 == xCount - 1) continue;
            if (rng.Randf() < removeChance) vToRemove.Add(seg);
        }
        foreach (var seg in vToRemove) vSegs.Remove(seg);
    }

    private static void AddRoadSegment(
        Node3D parent, Vector3 start, Vector3 end,
        float laneWidth, float laneGap, float shoulderWidth, float elevation,
        FastNoiseLite noise, float heightScale,
        StandardMaterial3D surfaceMat, StandardMaterial3D lineMat)
    {
        var dir = (end - start).Normalized();
        var perp = new Vector3(-dir.Z, 0, dir.X); // perpendicular on XZ plane

        float totalWidth = laneWidth * 2.0f + laneGap + shoulderWidth * 2.0f;

        // Sample terrain heights at endpoints.
        float h0 = TerrainGenerator.SampleHeight(noise, heightScale, start.X, start.Z) + elevation;
        float h1 = TerrainGenerator.SampleHeight(noise, heightScale, end.X, end.Z) + elevation;

        // Full road bed so roads remain readable even at distance.
        AddLaneQuad(parent, start, end, dir, perp, 0.0f, totalWidth, h0, h1, surfaceMat);

        // Lane 1 (left of centre)
        float offset1 = -(laneWidth / 2.0f + laneGap / 2.0f);
        AddLaneQuad(parent, start, end, dir, perp, offset1, laneWidth * 0.35f, h0 + 0.03f, h1 + 0.03f, lineMat);

        // Lane 2 (right of centre)
        float offset2 = laneWidth / 2.0f + laneGap / 2.0f;
        AddLaneQuad(parent, start, end, dir, perp, offset2, laneWidth * 0.35f, h0 + 0.03f, h1 + 0.03f, lineMat);

        // Centre line (thin emissive strip)
        AddLaneQuad(parent, start, end, dir, perp, 0, Mathf.Max(0.12f, laneGap * 0.75f), h0 + 0.04f, h1 + 0.04f, lineMat);
    }

    private static void AddLaneQuad(
        Node3D parent, Vector3 start, Vector3 end,
        Vector3 dir, Vector3 perp,
        float lateralOffset, float width, float h0, float h1,
        StandardMaterial3D mat)
    {
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        Vector3 centre0 = new Vector3(start.X, h0, start.Z) + perp * lateralOffset;
        Vector3 centre1 = new Vector3(end.X, h1, end.Z) + perp * lateralOffset;
        Vector3 side = perp * (width / 2.0f);

        var a = centre0 - side;
        var b = centre0 + side;
        var c = centre1 + side;
        var d = centre1 - side;

        var normal = Vector3.Up;
        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(c);
        st.SetNormal(normal);
        st.AddVertex(b);

        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(d);
        st.SetNormal(normal);
        st.AddVertex(c);

        st.SetMaterial(mat);
        var mesh = st.Commit();
        parent.AddChild(new MeshInstance3D
        {
            Mesh = mesh,
            MaterialOverride = mat,
        });
    }
}
