using System;

namespace Godot;

public struct Vector3
{
    public float X;
    public float Y;
    public float Z;

    public Vector3(float x, float y, float z)
    {
        X = x;
        Y = y;
        Z = z;
    }

    public float DistanceSquaredTo(Vector3 other)
    {
        float dx = X - other.X;
        float dy = Y - other.Y;
        float dz = Z - other.Z;
        return dx * dx + dy * dy + dz * dz;
    }

    public static Vector3 operator -(Vector3 value)
    {
        return new Vector3(-value.X, -value.Y, -value.Z);
    }
}

public class Node3D
{
}

public sealed class RandomNumberGenerator
{
    private Random _random = new();

    private ulong _seed;
    public ulong Seed
    {
        get => _seed;
        set
        {
            _seed = value;
            _random = new Random(unchecked((int)(value % int.MaxValue)));
        }
    }

    public float Randf()
    {
        return (float)_random.NextDouble();
    }
}
