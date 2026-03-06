using System;

namespace NeonTransit.Simulation;

public static class IntersectionSpacingValidator
{
    public readonly record struct Point2(float X, float Z);

    public static bool IsTooClose(Point2 a, Point2 b, float minimumSpacing)
    {
        float dx = a.X - b.X;
        float dz = a.Z - b.Z;
        return dx * dx + dz * dz < minimumSpacing * minimumSpacing;
    }

    public static bool SegmentEncroachesOnIntersection(
        Point2 segmentStart,
        Point2 segmentEnd,
        Point2 intersection,
        float minimumSpacing,
        float endpointExclusionDistance)
    {
        if (!TryTrim(segmentStart, segmentEnd, endpointExclusionDistance, out Point2 trimmedStart, out Point2 trimmedEnd))
        {
            return false;
        }

        return DistancePointToSegmentSquared(intersection, trimmedStart, trimmedEnd) < minimumSpacing * minimumSpacing;
    }

    private static bool TryTrim(Point2 start, Point2 end, float trimDistance, out Point2 trimmedStart, out Point2 trimmedEnd)
    {
        float dx = end.X - start.X;
        float dz = end.Z - start.Z;
        float length = MathF.Sqrt(dx * dx + dz * dz);
        if (length <= trimDistance * 2f + 0.0001f)
        {
            trimmedStart = default;
            trimmedEnd = default;
            return false;
        }

        float invLength = 1f / length;
        float trimX = dx * invLength * trimDistance;
        float trimZ = dz * invLength * trimDistance;
        trimmedStart = new Point2(start.X + trimX, start.Z + trimZ);
        trimmedEnd = new Point2(end.X - trimX, end.Z - trimZ);
        return true;
    }

    private static float DistancePointToSegmentSquared(Point2 point, Point2 start, Point2 end)
    {
        float dx = end.X - start.X;
        float dz = end.Z - start.Z;
        float lengthSquared = dx * dx + dz * dz;
        if (lengthSquared <= 0.0001f)
        {
            float ddx = point.X - start.X;
            float ddz = point.Z - start.Z;
            return ddx * ddx + ddz * ddz;
        }

        float t = ((point.X - start.X) * dx + (point.Z - start.Z) * dz) / lengthSquared;
        t = Math.Clamp(t, 0f, 1f);
        float nearestX = start.X + dx * t;
        float nearestZ = start.Z + dz * t;
        float deltaX = point.X - nearestX;
        float deltaZ = point.Z - nearestZ;
        return deltaX * deltaX + deltaZ * deltaZ;
    }
}
