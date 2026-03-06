namespace NeonTransit.Simulation;

public static class CarSpawnTraits
{
    public static Car Create(
        uint seed,
        int residenceBuildingId,
        int workplaceBuildingId,
        int spawnIndex,
        int accentIndex,
        int currentEdgeId)
    {
        uint baseHash = Mix(seed, (uint)residenceBuildingId);
        baseHash = Mix(baseHash, (uint)workplaceBuildingId);
        baseHash = Mix(baseHash, (uint)spawnIndex);

        return new Car
        {
            AccentIndex = accentIndex,
            LaneIndex = 0,
            IsPassing = false,
            CurrentEdgeId = currentEdgeId,
            Speed = 0.0f,
            PreferredCruiseMultiplier = Lerp(0.92f, 1.08f, UnitFloat(baseHash ^ 0x13579BDFu)),
            AccelerationMultiplier = Lerp(0.90f, 1.10f, UnitFloat(baseHash ^ 0x2468ACE0u)),
            ComfortGapMultiplier = Lerp(0.90f, 1.10f, UnitFloat(baseHash ^ 0xDEADBEEFu)),
        };
    }

    private static uint Mix(uint value, uint next)
    {
        uint hash = value ^ (next + 0x9E3779B9u + (value << 6) + (value >> 2));
        hash ^= hash >> 16;
        hash *= 0x7FEB352Du;
        hash ^= hash >> 15;
        hash *= 0x846CA68Bu;
        hash ^= hash >> 16;
        return hash;
    }

    private static float UnitFloat(uint value)
    {
        return (value & 0x00FFFFFFu) / 16777215.0f;
    }

    private static float Lerp(float min, float max, float t)
    {
        return min + (max - min) * t;
    }
}
