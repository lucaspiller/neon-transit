using System;

namespace Godot;

public struct Vector2
{
    public float X;
    public float Y;

    public Vector2(float x, float y)
    {
        X = x;
        Y = y;
    }
}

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

    public float DistanceTo(Vector3 other)
    {
        return MathF.Sqrt(DistanceSquaredTo(other));
    }

    public Vector3 Lerp(Vector3 other, float t)
    {
        return new Vector3(
            X + (other.X - X) * t,
            Y + (other.Y - Y) * t,
            Z + (other.Z - Z) * t);
    }

    public static Vector3 Zero => new Vector3(0f, 0f, 0f);
    public static Vector3 Up => new Vector3(0f, 1f, 0f);

    public static Vector3 operator -(Vector3 value)
    {
        return new Vector3(-value.X, -value.Y, -value.Z);
    }

    public static Vector3 operator +(Vector3 a, Vector3 b)
    {
        return new Vector3(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
    }

    public static Vector3 operator -(Vector3 a, Vector3 b)
    {
        return new Vector3(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    }

    public static Vector3 operator *(Vector3 value, float scalar)
    {
        return new Vector3(value.X * scalar, value.Y * scalar, value.Z * scalar);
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

    public float RandfRange(float min, float max)
    {
        return min + (max - min) * Randf();
    }
}

public static class Mathf
{
    public static float Abs(float value) => MathF.Abs(value);
    public static int Min(int a, int b) => Math.Min(a, b);
    public static int Max(int a, int b) => Math.Max(a, b);
    public static int CeilToInt(float value) => (int)MathF.Ceiling(value);
}
