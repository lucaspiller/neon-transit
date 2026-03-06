using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class RoadClearanceValidator
{
    public readonly record struct Point3(float X, float Y, float Z);
    public readonly record struct RoadStrip(string StripId, IReadOnlyList<Point3> Profile, float Width);
    public readonly record struct Violation(
        string StripId,
        float X,
        float Z,
        float RoadY,
        float TerrainY,
        float LateralOffset,
        float T,
        int ProfileSegmentIndex,
        float CenterX,
        float CenterZ);

    public static List<Violation> FindViolations(
        IReadOnlyList<RoadStrip> strips,
        Func<float, float, float> sampleTerrainHeight,
        float longitudinalStep = 1f,
        int lateralSamples = 5,
        float terrainTolerance = 0.01f,
        int maxViolations = 256)
    {
        var violations = new List<Violation>();
        if (lateralSamples < 2)
        {
            lateralSamples = 2;
        }

        foreach (RoadStrip strip in strips)
        {
            for (int profileIndex = 0; profileIndex < strip.Profile.Count - 1; profileIndex++)
            {
                Point3 start = strip.Profile[profileIndex];
                Point3 end = strip.Profile[profileIndex + 1];
                float dx = end.X - start.X;
                float dz = end.Z - start.Z;
                float segmentLength = MathF.Sqrt(dx * dx + dz * dz);
                if (segmentLength <= 0.0001f)
                {
                    continue;
                }

                float invLength = 1f / segmentLength;
                float perpX = -dz * invLength;
                float perpZ = dx * invLength;
                int samplesAlong = Math.Max(1, (int)MathF.Ceiling(segmentLength / MathF.Max(0.1f, longitudinalStep)));
                float halfWidth = strip.Width * 0.5f;

                for (int alongIndex = 0; alongIndex <= samplesAlong; alongIndex++)
                {
                    float t = samplesAlong == 0 ? 0f : (float)alongIndex / samplesAlong;
                    float centerX = start.X + dx * t;
                    float centerZ = start.Z + dz * t;
                    float roadY = start.Y + (end.Y - start.Y) * t;

                    for (int lateralIndex = 0; lateralIndex < lateralSamples; lateralIndex++)
                    {
                        float lateralT = lateralSamples == 1 ? 0.5f : (float)lateralIndex / (lateralSamples - 1);
                        float lateralOffset = -halfWidth + strip.Width * lateralT;
                        float sampleX = centerX + perpX * lateralOffset;
                        float sampleZ = centerZ + perpZ * lateralOffset;
                        float terrainY = sampleTerrainHeight(sampleX, sampleZ);

                        if (roadY + terrainTolerance >= terrainY)
                        {
                            continue;
                        }

                        violations.Add(new Violation(
                            strip.StripId,
                            sampleX,
                            sampleZ,
                            roadY,
                            terrainY,
                            lateralOffset,
                            t,
                            profileIndex,
                            centerX,
                            centerZ));

                        if (violations.Count >= maxViolations)
                        {
                            return violations;
                        }
                    }
                }
            }
        }

        return violations;
    }
}
