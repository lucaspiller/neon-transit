using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class TreePlacementRules
{
    public readonly record struct Point2(float X, float Y);
    public readonly record struct Bounds2(float MinX, float MinY, float MaxX, float MaxY)
    {
        public bool Contains(Point2 point)
        {
            return point.X >= MinX && point.X <= MaxX && point.Y >= MinY && point.Y <= MaxY;
        }
    }

    public static Bounds2 ExpandedBounds(IReadOnlyList<Point2> roadProfile, float roadWidth, float roadsideBuffer)
    {
        float clearance = roadWidth * 0.5f + roadsideBuffer;
        if (roadProfile.Count == 0)
        {
            return new Bounds2(0f, 0f, 0f, 0f);
        }

        float minX = roadProfile[0].X;
        float minY = roadProfile[0].Y;
        float maxX = roadProfile[0].X;
        float maxY = roadProfile[0].Y;

        for (int i = 1; i < roadProfile.Count; i++)
        {
            Point2 point = roadProfile[i];
            minX = Math.Min(minX, point.X);
            minY = Math.Min(minY, point.Y);
            maxX = Math.Max(maxX, point.X);
            maxY = Math.Max(maxY, point.Y);
        }

        return new Bounds2(minX - clearance, minY - clearance, maxX + clearance, maxY + clearance);
    }

    public static bool IsWithinRoadBuffer(
        Point2 point,
        IReadOnlyList<Point2> roadProfile,
        float roadWidth,
        float roadsideBuffer)
    {
        float clearance = roadWidth * 0.5f + roadsideBuffer;
        float clearanceSquared = clearance * clearance;

        if (roadProfile.Count == 0)
        {
            return false;
        }

        if (roadProfile.Count == 1)
        {
            return DistanceSquared(point, roadProfile[0]) < clearanceSquared;
        }

        for (int i = 0; i < roadProfile.Count - 1; i++)
        {
            if (DistanceSquaredToSegment(point, roadProfile[i], roadProfile[i + 1]) < clearanceSquared)
            {
                return true;
            }
        }

        return false;
    }

    private static float DistanceSquared(Point2 a, Point2 b)
    {
        float dx = a.X - b.X;
        float dy = a.Y - b.Y;
        return dx * dx + dy * dy;
    }

    private static float DistanceSquaredToSegment(Point2 point, Point2 start, Point2 end)
    {
        float dx = end.X - start.X;
        float dy = end.Y - start.Y;
        float lengthSquared = dx * dx + dy * dy;
        if (lengthSquared <= float.Epsilon)
        {
            return DistanceSquared(point, start);
        }

        float t = ((point.X - start.X) * dx + (point.Y - start.Y) * dy) / lengthSquared;
        t = Math.Clamp(t, 0f, 1f);

        float closestX = start.X + dx * t;
        float closestY = start.Y + dy * t;
        float offsetX = point.X - closestX;
        float offsetY = point.Y - closestY;
        return offsetX * offsetX + offsetY * offsetY;
    }
}
