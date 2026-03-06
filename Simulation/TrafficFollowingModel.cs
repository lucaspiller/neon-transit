namespace NeonTransit.Simulation;

public static class TrafficFollowingModel
{
    public const float MinimumStandstillGap = 2.1f;
    public const float DesiredTimeGapSeconds = 1.2f;
    public const float BrakingDeceleration = 8.0f;
    public const float Acceleration = 4.0f;

    public static float ComputeTargetSpeed(
        float speedLimit,
        float currentSpeed,
        float gapToLead,
        float leadSpeed,
        float comfortGapMultiplier)
    {
        float scaledStandstillGap = MinimumStandstillGap * comfortGapMultiplier;
        if (gapToLead <= scaledStandstillGap)
        {
            return 0.0f;
        }

        float desiredGap = scaledStandstillGap + currentSpeed * DesiredTimeGapSeconds * comfortGapMultiplier;
        if (gapToLead >= desiredGap)
        {
            return speedLimit;
        }

        float gapRatio = (gapToLead - scaledStandstillGap) / MathF.Max(0.001f, desiredGap - scaledStandstillGap);
        float cautiousSpeed = speedLimit * MathF.Max(0.0f, MathF.Min(1.0f, gapRatio));
        return MathF.Min(cautiousSpeed, leadSpeed);
    }

    public static float AdvanceSpeed(float currentSpeed, float targetSpeed, float dt)
    {
        if (currentSpeed < targetSpeed)
        {
            return MathF.Min(currentSpeed + Acceleration * dt, targetSpeed);
        }

        if (currentSpeed > targetSpeed)
        {
            return MathF.Max(currentSpeed - BrakingDeceleration * dt, targetSpeed);
        }

        return currentSpeed;
    }
}
