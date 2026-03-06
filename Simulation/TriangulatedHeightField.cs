using System;

namespace NeonTransit.Simulation;

public sealed class TriangulatedHeightField
{
    private readonly float[,] _heights;

    public TriangulatedHeightField(float size, int subdivisions, float[,] heights)
    {
        if (subdivisions <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(subdivisions));
        }

        if (heights.GetLength(0) != subdivisions + 1 || heights.GetLength(1) != subdivisions + 1)
        {
            throw new ArgumentException("Height array dimensions must match subdivisions + 1.", nameof(heights));
        }

        Size = size;
        Subdivisions = subdivisions;
        _heights = heights;
    }

    public float Size { get; }

    public int Subdivisions { get; }

    public float Step => Size / Subdivisions;

    public float Sample(float x, float z)
    {
        float halfSize = Size * 0.5f;
        float step = Step;
        float gridX = Math.Clamp((x + halfSize) / step, 0f, Subdivisions - 0.0001f);
        float gridZ = Math.Clamp((z + halfSize) / step, 0f, Subdivisions - 0.0001f);
        int cellX = Math.Clamp((int)MathF.Floor(gridX), 0, Subdivisions - 1);
        int cellZ = Math.Clamp((int)MathF.Floor(gridZ), 0, Subdivisions - 1);
        float localX = gridX - cellX;
        float localZ = gridZ - cellZ;

        float a = _heights[cellX, cellZ];
        float b = _heights[cellX + 1, cellZ];
        float c = _heights[cellX + 1, cellZ + 1];
        float d = _heights[cellX, cellZ + 1];

        if (localZ <= localX)
        {
            return a + localX * (b - a) + localZ * (c - b);
        }

        return a + localZ * (d - a) + localX * (c - d);
    }

    public float HeightAtVertex(int x, int z)
    {
        return _heights[x, z];
    }
}
