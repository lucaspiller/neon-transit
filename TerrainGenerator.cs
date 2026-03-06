using Godot;
using System.Collections.Generic;

namespace NeonTransit;

public static class TerrainGenerator
{
    private const float TriangleOverlayLift = 0.08f;

    /// <summary>
    /// Generate a terrain mesh centred at the origin.
    /// </summary>
    /// <param name="size">World-space width/depth of the terrain.</param>
    /// <param name="subdivisions">Vertices per axis (higher = smoother hills).</param>
    /// <param name="heightScale">Maximum hill height.</param>
    /// <param name="seed">Generation seed.</param>
    public static Node3D Generate(float size, int subdivisions, float heightScale, uint seed)
    {
        FastNoiseLite noise = CreateNoise(seed);

        float step = size / subdivisions;
        float halfSize = size / 2.0f;

        var heights = new float[subdivisions + 1, subdivisions + 1];
        for (int z = 0; z <= subdivisions; z++)
        {
            for (int x = 0; x <= subdivisions; x++)
            {
                float wx = -halfSize + x * step;
                float wz = -halfSize + z * step;
                heights[x, z] = noise.GetNoise2D(wx, wz) * heightScale;
            }
        }

        var root = new Node3D { Name = "Terrain" };

        var surfaceMaterial = NeonMaterials.TerrainSurface();
        var surfaceInstance = new MeshInstance3D
        {
            Name = "TerrainSurface",
            Mesh = CreateTerrainSurface(size, subdivisions, heights),
            MaterialOverride = surfaceMaterial,
        };
        root.AddChild(surfaceInstance);

        var overlayMaterial = NeonMaterials.TerrainTriangleLines();
        var overlayInstance = new MeshInstance3D
        {
            Name = "TerrainTriangles",
            Mesh = CreateTriangleOverlay(size, subdivisions, heights),
            MaterialOverride = overlayMaterial,
        };
        root.AddChild(overlayInstance);

        return root;
    }

    /// <summary>Sample terrain height at a world XZ position.</summary>
    public static float SampleHeight(FastNoiseLite noise, float heightScale, float x, float z)
    {
        return noise.GetNoise2D(x, z) * heightScale;
    }

    public static FastNoiseLite CreateNoise(uint seed)
    {
        var noise = new FastNoiseLite();
        noise.Seed = (int)seed;
        noise.NoiseType = FastNoiseLite.NoiseTypeEnum.Perlin;
        noise.Frequency = 0.014f;
        noise.FractalOctaves = 4;
        noise.FractalGain = 0.58f;
        return noise;
    }

    private static ArrayMesh CreateTerrainSurface(float size, int subdivisions, float[,] heights)
    {
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        float step = size / subdivisions;
        float halfSize = size / 2.0f;

        for (int z = 0; z < subdivisions; z++)
        {
            for (int x = 0; x < subdivisions; x++)
            {
                var a = VertexFor(x, z, heights, halfSize, step);
                var b = VertexFor(x + 1, z, heights, halfSize, step);
                var c = VertexFor(x + 1, z + 1, heights, halfSize, step);
                var d = VertexFor(x, z + 1, heights, halfSize, step);

                Vector3 normal1 = TriangleNormal(a, c, b);
                st.SetNormal(normal1);
                st.AddVertex(a);
                st.SetNormal(normal1);
                st.AddVertex(c);
                st.SetNormal(normal1);
                st.AddVertex(b);

                Vector3 normal2 = TriangleNormal(a, d, c);
                st.SetNormal(normal2);
                st.AddVertex(a);
                st.SetNormal(normal2);
                st.AddVertex(d);
                st.SetNormal(normal2);
                st.AddVertex(c);
            }
        }

        st.SetMaterial(NeonMaterials.TerrainSurface());
        return st.Commit();
    }

    private static ArrayMesh CreateTriangleOverlay(float size, int subdivisions, float[,] heights)
    {
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Lines);

        float step = size / subdivisions;
        float halfSize = size / 2.0f;
        var edges = new HashSet<(int x0, int z0, int x1, int z1)>();

        for (int z = 0; z < subdivisions; z++)
        {
            for (int x = 0; x < subdivisions; x++)
            {
                AddEdge(x, z, x + 1, z, heights, halfSize, step, edges, st);
                AddEdge(x + 1, z, x + 1, z + 1, heights, halfSize, step, edges, st);
                AddEdge(x + 1, z + 1, x, z, heights, halfSize, step, edges, st);
                AddEdge(x, z, x, z + 1, heights, halfSize, step, edges, st);
                AddEdge(x, z + 1, x + 1, z + 1, heights, halfSize, step, edges, st);
            }
        }

        st.SetMaterial(NeonMaterials.TerrainTriangleLines());
        return st.Commit();
    }

    private static void AddEdge(
        int x0,
        int z0,
        int x1,
        int z1,
        float[,] heights,
        float halfSize,
        float step,
        HashSet<(int x0, int z0, int x1, int z1)> edges,
        SurfaceTool st)
    {
        var key = x0 < x1 || (x0 == x1 && z0 <= z1)
            ? (x0, z0, x1, z1)
            : (x1, z1, x0, z0);

        if (!edges.Add(key))
        {
            return;
        }

        Vector3 start = VertexFor(key.Item1, key.Item2, heights, halfSize, step) + Vector3.Up * TriangleOverlayLift;
        Vector3 end = VertexFor(key.Item3, key.Item4, heights, halfSize, step) + Vector3.Up * TriangleOverlayLift;
        st.AddVertex(start);
        st.AddVertex(end);
    }

    private static Vector3 VertexFor(int x, int z, float[,] heights, float halfSize, float step)
    {
        return new Vector3(
            -halfSize + x * step,
            heights[x, z],
            -halfSize + z * step);
    }

    private static Vector3 TriangleNormal(Vector3 a, Vector3 b, Vector3 c)
    {
        return (b - a).Cross(c - a).Normalized();
    }
}
