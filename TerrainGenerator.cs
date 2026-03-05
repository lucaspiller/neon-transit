using Godot;

namespace NeonTransit;

public static class TerrainGenerator
{
    /// <summary>
    /// Generate a terrain mesh centred at the origin.
    /// </summary>
    /// <param name="size">World-space width/depth of the terrain.</param>
    /// <param name="subdivisions">Vertices per axis (higher = smoother hills).</param>
    /// <param name="heightScale">Maximum hill height.</param>
    /// <param name="seed">Generation seed.</param>
    public static MeshInstance3D Generate(float size, int subdivisions, float heightScale, uint seed)
    {
        var noise = new FastNoiseLite();
        noise.Seed = (int)seed;
        noise.NoiseType = FastNoiseLite.NoiseTypeEnum.Perlin;
        noise.Frequency = 0.01f;
        noise.FractalOctaves = 3;

        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        float step = size / subdivisions;
        float halfSize = size / 2.0f;

        // Generate vertices in a grid, sample noise for Y.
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

        // Build triangles.
        for (int z = 0; z < subdivisions; z++)
        {
            for (int x = 0; x < subdivisions; x++)
            {
                float x0 = -halfSize + x * step;
                float x1 = x0 + step;
                float z0 = -halfSize + z * step;
                float z1 = z0 + step;

                var a = new Vector3(x0, heights[x, z], z0);
                var b = new Vector3(x1, heights[x + 1, z], z0);
                var c = new Vector3(x1, heights[x + 1, z + 1], z1);
                var d = new Vector3(x0, heights[x, z + 1], z1);

                // Triangle 1: a-c-b
                st.SetNormal(TriangleNormal(a, c, b));
                st.AddVertex(a);
                st.AddVertex(c);
                st.SetNormal(TriangleNormal(a, c, b));
                st.AddVertex(b);

                // Triangle 2: a-d-c
                st.SetNormal(TriangleNormal(a, d, c));
                st.AddVertex(a);
                st.AddVertex(d);
                st.SetNormal(TriangleNormal(a, d, c));
                st.AddVertex(c);
            }
        }

        var terrainMaterial = NeonMaterials.Terrain();
        st.SetMaterial(terrainMaterial);
        var mesh = st.Commit();

        var instance = new MeshInstance3D
        {
            Mesh = mesh,
            Name = "Terrain",
            MaterialOverride = terrainMaterial,
        };
        return instance;
    }

    /// <summary>Sample terrain height at a world XZ position.</summary>
    public static float SampleHeight(FastNoiseLite noise, float heightScale, float x, float z)
    {
        return noise.GetNoise2D(x, z) * heightScale;
    }

    private static Vector3 TriangleNormal(Vector3 a, Vector3 b, Vector3 c)
    {
        return (b - a).Cross(c - a).Normalized();
    }
}
