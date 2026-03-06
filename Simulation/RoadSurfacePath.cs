using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class RoadSurfacePath
{
    public readonly record struct Point3(float X, float Y, float Z);
    public readonly record struct ProfileSegment(Point3 Start, Point3 End, float Length, float DirectionX, float DirectionZ, float PerpendicularX, float PerpendicularZ);

    public static List<Point3> BuildProfile(
        float startX,
        float startZ,
        float startY,
        float endX,
        float endZ,
        float endY,
        float maxStepLength,
        float clearance,
        Func<float, float, float> sampleTerrainHeight,
        float lateralSampleHalfWidth = 0f)
    {
        const int maxRefinements = 24;

        float dx = endX - startX;
        float dz = endZ - startZ;
        float distance = MathF.Sqrt(dx * dx + dz * dz);
        int segments = Math.Max(1, (int)MathF.Ceiling(distance / MathF.Max(0.1f, maxStepLength)));
        float invDistance = distance > 0.0001f ? 1f / distance : 0f;
        float perpX = -dz * invDistance;
        float perpZ = dx * invDistance;

        var result = new List<Point3>(segments + 1);
        for (int i = 0; i <= segments; i++)
        {
            float t = segments == 0 ? 0f : (float)i / segments;
            float x = startX + dx * t;
            float z = startZ + dz * t;
            float lineY = startY + (endY - startY) * t;
            float terrainY = SampleRequiredTerrainHeight(
                x,
                z,
                perpX,
                perpZ,
                lateralSampleHalfWidth,
                sampleTerrainHeight) + clearance;

            if (i == 0)
            {
                result.Add(new Point3(x, startY, z));
                continue;
            }

            if (i == segments)
            {
                result.Add(new Point3(x, endY, z));
                continue;
            }

            result.Add(new Point3(x, MathF.Max(lineY, terrainY), z));
        }

        float validationStep = MathF.Min(1.0f, MathF.Max(0.25f, maxStepLength * 0.25f));
        int lateralValidatorSamples = lateralSampleHalfWidth > 0.001f ? 7 : 3;
        for (int refinement = 0; refinement < maxRefinements; refinement++)
        {
            var strip = new RoadClearanceValidator.RoadStrip(
                "profile",
                result.ConvertAll(point => new RoadClearanceValidator.Point3(point.X, point.Y, point.Z)),
                lateralSampleHalfWidth * 2f);
            List<RoadClearanceValidator.Violation> violations = RoadClearanceValidator.FindViolations(
                new[] { strip },
                sampleTerrainHeight,
                longitudinalStep: validationStep,
                lateralSamples: lateralValidatorSamples,
                terrainTolerance: 0.01f,
                maxViolations: 16);

            if (violations.Count == 0)
            {
                break;
            }

            if (!RefineProfileAtWorstViolation(
                result,
                violations,
                clearance,
                lateralSampleHalfWidth,
                sampleTerrainHeight))
            {
                break;
            }
        }

        return result;
    }

    public static List<ProfileSegment> BuildSegments(IReadOnlyList<Point3> profile)
    {
        var segments = new List<ProfileSegment>();
        for (int i = 0; i < profile.Count - 1; i++)
        {
            Point3 start = profile[i];
            Point3 end = profile[i + 1];
            float dx = end.X - start.X;
            float dz = end.Z - start.Z;
            float length = MathF.Sqrt(dx * dx + dz * dz);
            if (length <= 0.0001f)
            {
                continue;
            }

            float directionX = dx / length;
            float directionZ = dz / length;
            segments.Add(new ProfileSegment(
                start,
                end,
                length,
                directionX,
                directionZ,
                -directionZ,
                directionX));
        }

        return segments;
    }

    private static float SampleRequiredTerrainHeight(
        float x,
        float z,
        float perpX,
        float perpZ,
        float lateralSampleHalfWidth,
        Func<float, float, float> sampleTerrainHeight)
    {
        float maxHeight = sampleTerrainHeight(x, z);
        if (lateralSampleHalfWidth <= 0.001f)
        {
            return maxHeight;
        }

        float[] offsets = new[] { -lateralSampleHalfWidth, 0f, lateralSampleHalfWidth };
        foreach (float offset in offsets)
        {
            float sampleX = x + perpX * offset;
            float sampleZ = z + perpZ * offset;
            maxHeight = MathF.Max(maxHeight, sampleTerrainHeight(sampleX, sampleZ));
        }

        return maxHeight;
    }

    private static bool RefineProfileAtWorstViolation(
        List<Point3> profile,
        List<RoadClearanceValidator.Violation> violations,
        float clearance,
        float lateralSampleHalfWidth,
        Func<float, float, float> sampleTerrainHeight)
    {
        RoadClearanceValidator.Violation worst = violations[0];
        float worstPenetration = worst.TerrainY - worst.RoadY;

        for (int i = 1; i < violations.Count; i++)
        {
            RoadClearanceValidator.Violation candidate = violations[i];
            float candidatePenetration = candidate.TerrainY - candidate.RoadY;
            if (candidatePenetration > worstPenetration)
            {
                worst = candidate;
                worstPenetration = candidatePenetration;
            }
        }

        int segmentIndex = worst.ProfileSegmentIndex;
        if (segmentIndex < 0 || segmentIndex >= profile.Count - 1)
        {
            return false;
        }

        Point3 start = profile[segmentIndex];
        Point3 end = profile[segmentIndex + 1];
        float dx = end.X - start.X;
        float dz = end.Z - start.Z;
        float segmentLength = MathF.Sqrt(dx * dx + dz * dz);
        if (segmentLength <= 0.0001f)
        {
            return false;
        }

        float invLength = 1f / segmentLength;
        float perpX = -dz * invLength;
        float perpZ = dx * invLength;
        float t = Math.Clamp(worst.T, 0f, 1f);

        if (segmentLength * t <= 0.25f)
        {
            return RaiseProfilePoint(
                profile,
                segmentIndex,
                perpX,
                perpZ,
                clearance,
                lateralSampleHalfWidth,
                sampleTerrainHeight);
        }

        if (segmentLength * (1f - t) <= 0.25f)
        {
            return RaiseProfilePoint(
                profile,
                segmentIndex + 1,
                perpX,
                perpZ,
                clearance,
                lateralSampleHalfWidth,
                sampleTerrainHeight);
        }

        float x = start.X + dx * t;
        float z = start.Z + dz * t;
        float lineY = start.Y + (end.Y - start.Y) * t;
        float requiredY = MathF.Max(
            lineY,
            SampleRequiredTerrainHeight(x, z, perpX, perpZ, lateralSampleHalfWidth, sampleTerrainHeight) + clearance);
        profile.Insert(segmentIndex + 1, new Point3(x, requiredY, z));
        return true;
    }

    private static bool RaiseProfilePoint(
        List<Point3> profile,
        int pointIndex,
        float perpX,
        float perpZ,
        float clearance,
        float lateralSampleHalfWidth,
        Func<float, float, float> sampleTerrainHeight)
    {
        Point3 point = profile[pointIndex];
        float requiredY = SampleRequiredTerrainHeight(
            point.X,
            point.Z,
            perpX,
            perpZ,
            lateralSampleHalfWidth,
            sampleTerrainHeight) + clearance;
        if (requiredY <= point.Y + 0.001f)
        {
            return false;
        }

        profile[pointIndex] = new Point3(point.X, requiredY, point.Z);
        return true;
    }
}
