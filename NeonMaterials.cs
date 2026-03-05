using Godot;

namespace NeonTransit;

public static class NeonMaterials
{
    // Curated neon palette
    private static readonly Color[] NeonPalette = new[]
    {
        new Color(0.0f, 1.0f, 1.0f),   // cyan
        new Color(1.0f, 0.0f, 0.8f),   // magenta
        new Color(1.0f, 0.2f, 0.6f),   // hot pink
        new Color(0.2f, 0.4f, 1.0f),   // electric blue
        new Color(1.0f, 0.5f, 0.0f),   // orange
        new Color(0.0f, 1.0f, 0.4f),   // green
    };

    /// <summary>Pick a palette colour deterministically from an index.</summary>
    public static Color PaletteColor(int index)
    {
        return NeonPalette[((index % NeonPalette.Length) + NeonPalette.Length) % NeonPalette.Length];
    }

    /// <summary>Dark building body material with faint emissive tint.</summary>
    public static StandardMaterial3D BuildingBody(Color accent)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.03f, 0.03f, 0.06f),
            EmissionEnabled = true,
            Emission = accent * 0.08f,
            EmissionEnergyMultiplier = 1.0f,
        };
    }

    /// <summary>Bright emissive edge/accent material.</summary>
    public static StandardMaterial3D BuildingEdge(Color accent)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = accent,
            EmissionEnabled = true,
            Emission = accent,
            EmissionEnergyMultiplier = 2.5f,
        };
    }

    /// <summary>Dark road surface.</summary>
    public static StandardMaterial3D RoadSurface()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.06f, 0.06f, 0.08f),
        };
    }

    /// <summary>Glowing road centre line.</summary>
    public static StandardMaterial3D RoadCentreLine()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.0f, 0.6f, 1.0f),
            EmissionEnabled = true,
            Emission = new Color(0.0f, 0.6f, 1.0f),
            EmissionEnergyMultiplier = 2.0f,
        };
    }

    /// <summary>Dark terrain surface.</summary>
    public static StandardMaterial3D Terrain()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.02f, 0.02f, 0.04f),
            EmissionEnabled = true,
            Emission = new Color(0.02f, 0.03f, 0.06f),
            EmissionEnergyMultiplier = 0.3f,
        };
    }
}
