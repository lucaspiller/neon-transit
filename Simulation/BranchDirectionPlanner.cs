using System;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public static class BranchDirectionPlanner
{
    public static List<float> BuildPrimaryAngles(
        float parentAngleRadians,
        int branchPairs,
        int seed)
    {
        var rng = new Random(seed);
        int pairCount = Math.Max(1, branchPairs);
        var angles = new List<float>(pairCount * 2);

        for (int i = 0; i < pairCount; i++)
        {
            float spread = i * 0.18f;
            float leftJitter = (float)(rng.NextDouble() * 0.4 - 0.2);
            float rightJitter = (float)(rng.NextDouble() * 0.4 - 0.2);
            angles.Add(NormalizeAngle(parentAngleRadians + MathF.PI * 0.5f + spread + leftJitter));
            angles.Add(NormalizeAngle(parentAngleRadians - MathF.PI * 0.5f - spread + rightJitter));
        }

        return angles;
    }

    public static float BuildSubBranchAngle(
        float incomingAngleRadians,
        int seed)
    {
        var rng = new Random(seed);
        float jitter = (float)(rng.NextDouble() * 0.8 - 0.4);
        return NormalizeAngle(incomingAngleRadians + jitter);
    }

    public static float SmallestAngleDelta(float a, float b)
    {
        return NormalizeAngle(a - b);
    }

    private static float NormalizeAngle(float angle)
    {
        while (angle <= -MathF.PI)
        {
            angle += MathF.Tau;
        }

        while (angle > MathF.PI)
        {
            angle -= MathF.Tau;
        }

        return angle;
    }
}
