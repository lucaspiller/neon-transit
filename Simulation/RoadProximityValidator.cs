using System;

namespace NeonTransit.Simulation;

public static class RoadProximityValidator
{
    public readonly record struct Point2(float X, float Z);

    public static bool HasParallelConflict(
        Point2 candidateStart,
        Point2 candidateEnd,
        float candidateWidth,
        Point2 existingStart,
        Point2 existingEnd,
        float existingWidth,
        float endpointExclusionDistance,
        float spacingBuffer,
        float parallelAngleThresholdRadians)
    {
        if (!TryTrim(candidateStart, candidateEnd, endpointExclusionDistance, out Point2 trimmedCandidateStart, out Point2 trimmedCandidateEnd) ||
            !TryTrim(existingStart, existingEnd, endpointExclusionDistance, out Point2 trimmedExistingStart, out Point2 trimmedExistingEnd))
        {
            return false;
        }

        float candidateDx = trimmedCandidateEnd.X - trimmedCandidateStart.X;
        float candidateDz = trimmedCandidateEnd.Z - trimmedCandidateStart.Z;
        float existingDx = trimmedExistingEnd.X - trimmedExistingStart.X;
        float existingDz = trimmedExistingEnd.Z - trimmedExistingStart.Z;
        float candidateLength = MathF.Sqrt(candidateDx * candidateDx + candidateDz * candidateDz);
        float existingLength = MathF.Sqrt(existingDx * existingDx + existingDz * existingDz);
        if (candidateLength <= 0.0001f || existingLength <= 0.0001f)
        {
            return false;
        }

        float dot = (candidateDx * existingDx + candidateDz * existingDz) / (candidateLength * existingLength);
        if (MathF.Abs(dot) < MathF.Cos(parallelAngleThresholdRadians))
        {
            return false;
        }

        float minAllowedDistance = (candidateWidth + existingWidth) * 0.5f + spacingBuffer;
        float distanceSquared = SegmentDistanceSquared(
            trimmedCandidateStart,
            trimmedCandidateEnd,
            trimmedExistingStart,
            trimmedExistingEnd);
        return distanceSquared < minAllowedDistance * minAllowedDistance;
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

    private static float SegmentDistanceSquared(Point2 a0, Point2 a1, Point2 b0, Point2 b1)
    {
        float best = MathF.Min(
            DistancePointToSegmentSquared(a0, b0, b1),
            DistancePointToSegmentSquared(a1, b0, b1));
        best = MathF.Min(best, DistancePointToSegmentSquared(b0, a0, a1));
        best = MathF.Min(best, DistancePointToSegmentSquared(b1, a0, a1));
        return best;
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
