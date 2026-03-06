using System;
using System.Collections.Generic;
using Godot;

namespace NeonTransit.Simulation;

public enum DistrictType
{
    Downtown,
    Residential,
    Commercial,
    Industrial,
    Leisure,
}

public struct District
{
    public int Id;
    public Vector3 Position;
    public DistrictType Type;
    public float Radius;
}

public static class DistrictGenerator
{
    public static List<District> Generate(
        float citySize,
        float minDistrictSpacing,
        uint seed,
        FastNoiseLite noise,
        float heightScale,
        float waterLevel,
        float maxSlopeForDistrict = 0.4f)
    {
        float halfSize = citySize / 2f;
        float maxDistance = halfSize * 0.8f;

        var rawPoints = PoissonDiskSampler.Sample(
            width: citySize,
            height: citySize,
            minDistance: minDistrictSpacing,
            seed: seed ^ 0xD157u,
            reject: point =>
            {
                float worldX = point.X - halfSize;
                float worldZ = point.Y - halfSize;
                float height = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ);
                if (height < waterLevel)
                {
                    return true;
                }

                float step = 2f;
                float east = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX + step, worldZ);
                float west = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX - step, worldZ);
                float north = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ + step);
                float south = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ - step);
                float slope = (MathF.Abs(east - west) + MathF.Abs(north - south)) / (4f * step);
                return slope > maxSlopeForDistrict;
            });

        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xD158u;

        var districts = new List<District>();
        for (int i = 0; i < rawPoints.Count; i++)
        {
            float worldX = rawPoints[i].X - halfSize;
            float worldZ = rawPoints[i].Y - halfSize;
            float y = NeonTransit.TerrainGenerator.SampleHeight(noise, heightScale, worldX, worldZ);
            float distanceFromCentre = MathF.Sqrt(worldX * worldX + worldZ * worldZ);

            districts.Add(new District
            {
                Id = i,
                Position = new Vector3(worldX, y, worldZ),
                Type = ChooseDistrictType(rng, distanceFromCentre, maxDistance),
                Radius = minDistrictSpacing * 0.4f,
            });
        }

        return districts;
    }

    private static DistrictType ChooseDistrictType(
        RandomNumberGenerator rng,
        float distanceFromCentre,
        float maxDistance)
    {
        float ratio = maxDistance > 0f ? distanceFromCentre / maxDistance : 1f;
        float roll = rng.Randf();

        if (ratio < 0.25f)
        {
            if (roll < 0.4f)
            {
                return DistrictType.Downtown;
            }

            if (roll < 0.8f)
            {
                return DistrictType.Commercial;
            }

            return DistrictType.Leisure;
        }

        if (ratio > 0.7f)
        {
            if (roll < 0.6f)
            {
                return DistrictType.Residential;
            }

            if (roll < 0.8f)
            {
                return DistrictType.Industrial;
            }

            return DistrictType.Commercial;
        }

        if (roll < 0.3f)
        {
            return DistrictType.Residential;
        }

        if (roll < 0.6f)
        {
            return DistrictType.Commercial;
        }

        if (roll < 0.8f)
        {
            return DistrictType.Industrial;
        }

        return DistrictType.Leisure;
    }
}
