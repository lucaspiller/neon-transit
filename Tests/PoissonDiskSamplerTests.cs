using System;
using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class PoissonDiskSamplerTests
{
    [Fact]
    public void AllPointsRespectMinimumDistance()
    {
        var points = PoissonDiskSampler.Sample(
            width: 100f, height: 100f, minDistance: 10f, seed: 42);

        Assert.True(points.Count > 0, "Should produce at least one point");

        for (int i = 0; i < points.Count; i++)
        {
            for (int j = i + 1; j < points.Count; j++)
            {
                float dx = points[i].X - points[j].X;
                float dy = points[i].Y - points[j].Y;
                float dist = MathF.Sqrt(dx * dx + dy * dy);
                Assert.True(dist >= 10f - 0.001f,
                    $"Points {i} and {j} too close: {dist:F3}");
            }
        }
    }

    [Fact]
    public void AllPointsInsideBounds()
    {
        var points = PoissonDiskSampler.Sample(
            width: 50f, height: 80f, minDistance: 5f, seed: 123);

        foreach (var p in points)
        {
            Assert.InRange(p.X, 0f, 50f);
            Assert.InRange(p.Y, 0f, 80f);
        }
    }

    [Fact]
    public void DeterministicWithSameSeed()
    {
        var a = PoissonDiskSampler.Sample(width: 100f, height: 100f, minDistance: 10f, seed: 99);
        var b = PoissonDiskSampler.Sample(width: 100f, height: 100f, minDistance: 10f, seed: 99);

        Assert.Equal(a.Count, b.Count);
        for (int i = 0; i < a.Count; i++)
        {
            Assert.Equal(a[i].X, b[i].X, precision: 5);
            Assert.Equal(a[i].Y, b[i].Y, precision: 5);
        }
    }

    [Fact]
    public void RejectFilterExcludesPoints()
    {
        var points = PoissonDiskSampler.Sample(
            width: 100f, height: 100f, minDistance: 10f, seed: 42,
            reject: p => p.X > 50f && p.Y > 50f);

        foreach (var p in points)
        {
            Assert.False(p.X > 50f && p.Y > 50f,
                $"Point ({p.X:F1}, {p.Y:F1}) should have been rejected");
        }
    }
}
