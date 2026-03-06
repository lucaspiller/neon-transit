using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

/// <summary>
/// Bridson's algorithm for Poisson disk sampling in 2D.
/// No Godot dependency.
/// </summary>
public static class PoissonDiskSampler
{
    public struct Point2D
    {
        public float X;
        public float Y;

        public Point2D(float x, float y)
        {
            X = x;
            Y = y;
        }
    }

    public static List<Point2D> Sample(
        float width,
        float height,
        float minDistance,
        uint seed,
        Func<Point2D, bool>? reject = null,
        int maxCandidates = 30)
    {
        var rng = new Random((int)seed);
        float cellSize = minDistance / MathF.Sqrt(2f);
        int gridWidth = (int)MathF.Ceiling(width / cellSize);
        int gridHeight = (int)MathF.Ceiling(height / cellSize);
        var grid = new int[gridWidth * gridHeight];
        Array.Fill(grid, -1);

        var points = new List<Point2D>();
        var active = new List<int>();

        if (!TryCreateSeed(width, height, reject, rng, out Point2D firstPoint))
        {
            return points;
        }

        points.Add(firstPoint);
        active.Add(0);
        int seedX = (int)(firstPoint.X / cellSize);
        int seedY = (int)(firstPoint.Y / cellSize);
        grid[seedY * gridWidth + seedX] = 0;

        while (active.Count > 0)
        {
            int activeIndex = rng.Next(active.Count);
            Point2D point = points[active[activeIndex]];
            bool found = false;

            for (int candidateIndex = 0; candidateIndex < maxCandidates; candidateIndex++)
            {
                float angle = (float)(rng.NextDouble() * Math.PI * 2.0);
                float radius = minDistance + (float)(rng.NextDouble() * minDistance);
                var candidate = new Point2D(
                    point.X + MathF.Cos(angle) * radius,
                    point.Y + MathF.Sin(angle) * radius);

                if (candidate.X < 0f || candidate.X > width || candidate.Y < 0f || candidate.Y > height)
                {
                    continue;
                }

                if (reject is not null && reject(candidate))
                {
                    continue;
                }

                int cellX = (int)(candidate.X / cellSize);
                int cellY = (int)(candidate.Y / cellSize);
                if (!IsFarEnough(candidate, cellX, cellY, grid, gridWidth, gridHeight, points, minDistance))
                {
                    continue;
                }

                int pointIndex = points.Count;
                points.Add(candidate);
                active.Add(pointIndex);
                grid[cellY * gridWidth + cellX] = pointIndex;
                found = true;
                break;
            }

            if (!found)
            {
                active.RemoveAt(activeIndex);
            }
        }

        return points;
    }

    private static bool TryCreateSeed(
        float width,
        float height,
        Func<Point2D, bool>? reject,
        Random rng,
        out Point2D point)
    {
        for (int attempt = 0; attempt < 100; attempt++)
        {
            point = new Point2D(
                (float)(rng.NextDouble() * width),
                (float)(rng.NextDouble() * height));

            if (reject is null || !reject(point))
            {
                return true;
            }
        }

        point = default;
        return false;
    }

    private static bool IsFarEnough(
        Point2D candidate,
        int cellX,
        int cellY,
        int[] grid,
        int gridWidth,
        int gridHeight,
        List<Point2D> points,
        float minDistance)
    {
        float minDistanceSquared = minDistance * minDistance;
        for (int offsetY = -2; offsetY <= 2; offsetY++)
        {
            for (int offsetX = -2; offsetX <= 2; offsetX++)
            {
                int neighborX = cellX + offsetX;
                int neighborY = cellY + offsetY;
                if (neighborX < 0 || neighborX >= gridWidth || neighborY < 0 || neighborY >= gridHeight)
                {
                    continue;
                }

                int pointIndex = grid[neighborY * gridWidth + neighborX];
                if (pointIndex < 0)
                {
                    continue;
                }

                float dx = candidate.X - points[pointIndex].X;
                float dy = candidate.Y - points[pointIndex].Y;
                if (dx * dx + dy * dy < minDistanceSquared)
                {
                    return false;
                }
            }
        }

        return true;
    }
}
