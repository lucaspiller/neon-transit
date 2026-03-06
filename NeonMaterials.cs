using Godot;
using NeonTransit.Simulation;

namespace NeonTransit;

public static class NeonMaterials
{
    public static readonly Color SceneInk = new(0.01f, 0.02f, 0.05f);
    public static readonly Color TerrainFill = new(0.04f, 0.12f, 0.10f);
    public static readonly Color TerrainGlow = new(0.07f, 0.22f, 0.16f);
    public static readonly Color CoolEdge = new(0.16f, 0.76f, 0.90f);
    public static readonly Color CoolEdgeSecondary = new(0.08f, 0.46f, 0.66f);
    public static readonly Color CoolRoadGlow = new(0.05f, 0.28f, 0.42f);
    public static readonly Color AmberHighlight = new(0.97f, 0.58f, 0.14f);
    public static readonly Color DimNeutral = new(0.22f, 0.30f, 0.38f);

    private static readonly Color[] AccentPalette = new[]
    {
        CoolEdge,
        new Color(0.12f, 0.62f, 0.86f),
        new Color(0.10f, 0.40f, 0.58f),
        CoolEdgeSecondary,
        AmberHighlight,
    };

    public static Color PaletteColor(int index)
    {
        return AccentPalette[((index % AccentPalette.Length) + AccentPalette.Length) % AccentPalette.Length];
    }

    public static StandardMaterial3D TerrainSurface()
    {
        return MakeMaterial(
            TerrainFill,
            TerrainGlow,
            1.3f,
            shadeless: false,
            cullDisabled: true,
            roughness: 0.92f);
    }

    public static StandardMaterial3D TerrainTriangleLines()
    {
        return MakeMaterial(
            new Color(0.18f, 0.58f, 0.38f, 0.52f),
            new Color(0.22f, 0.68f, 0.44f),
            0.92f,
            transparency: BaseMaterial3D.TransparencyEnum.Alpha,
            cullDisabled: true);
    }

    public static StandardMaterial3D RoadSurface()
    {
        return MakeMaterial(
            new Color(0.02f, 0.05f, 0.08f),
            CoolRoadGlow,
            0.55f,
            roughness: 0.95f);
    }

    public static StandardMaterial3D LocalRoadSurface()
    {
        return MakeMaterial(
            new Color(0.015f, 0.035f, 0.055f),
            CoolRoadGlow * 0.72f,
            0.34f,
            roughness: 0.98f);
    }

    public static StandardMaterial3D RoadLaneLine()
    {
        return MakeMaterial(
            new Color(0.12f, 0.50f, 0.68f),
            CoolEdge.Lerp(new Color(0.30f, 0.88f, 0.98f), 0.3f),
            1.8f);
    }

    public static StandardMaterial3D RoadCentreLine()
    {
        return MakeMaterial(
            new Color(0.14f, 0.58f, 0.78f),
            new Color(0.34f, 0.92f, 0.98f),
            2.3f);
    }

    public static StandardMaterial3D BuildingBody(bool useAmberAccent = false)
    {
        Color accent = useAmberAccent ? AmberHighlight : CoolEdgeSecondary;
        return MakeMaterial(
            new Color(0.19f, 0.33f, 0.48f, 0.60f),
            accent.Lerp(CoolEdge, 0.68f) * 1.28f,
            2.45f,
            transparency: BaseMaterial3D.TransparencyEnum.AlphaDepthPrePass,
            roughness: 0.7f);
    }

    public static StandardMaterial3D BuildingBody(Color accent)
    {
        Color tint = accent.Lerp(CoolEdgeSecondary, 0.65f);
        return MakeMaterial(
            new Color(0.19f, 0.33f, 0.48f, 0.60f),
            tint.Lerp(CoolEdge, 0.58f) * 1.28f,
            2.45f,
            transparency: BaseMaterial3D.TransparencyEnum.AlphaDepthPrePass,
            roughness: 0.7f);
    }

    public static StandardMaterial3D BuildingEdge(bool useAmberAccent = false)
    {
        Color accent = useAmberAccent ? AmberHighlight : CoolEdge;
        return MakeMaterial(
            new Color(accent.R, accent.G, accent.B, 0.12f),
            accent,
            useAmberAccent ? 1.75f : 1.35f,
            transparency: BaseMaterial3D.TransparencyEnum.AlphaHash);
    }

    public static StandardMaterial3D BuildingEdge(Color accent)
    {
        bool useAmberAccent = ColorDistanceSquared(accent, AmberHighlight) < 0.05f;
        Color edge = useAmberAccent ? AmberHighlight : accent.Lerp(CoolEdge, 0.55f);
        return MakeMaterial(
            new Color(edge.R, edge.G, edge.B, 0.12f),
            edge,
            useAmberAccent ? 1.75f : 1.35f,
            transparency: BaseMaterial3D.TransparencyEnum.AlphaHash);
    }

    public static StandardMaterial3D PedestrianPath(PedestrianEdgeKind kind)
    {
        return kind switch
        {
            PedestrianEdgeKind.Crossing => MakeMaterial(
                new Color(CoolEdge.R, CoolEdge.G, CoolEdge.B, 0.26f),
                CoolEdge,
                1.05f,
                transparency: BaseMaterial3D.TransparencyEnum.Alpha),
            PedestrianEdgeKind.BuildingAccess => MakeMaterial(
                new Color(CoolEdgeSecondary.R, CoolEdgeSecondary.G, CoolEdgeSecondary.B, 0.18f),
                CoolEdgeSecondary,
                0.78f,
                transparency: BaseMaterial3D.TransparencyEnum.Alpha),
            _ => MakeMaterial(
                new Color(CoolRoadGlow.R, CoolRoadGlow.G, CoolRoadGlow.B, 0.22f),
                CoolRoadGlow,
                0.74f,
                transparency: BaseMaterial3D.TransparencyEnum.Alpha),
        };
    }

    public static StandardMaterial3D CongestionOverlay(float intensity = 0.0f)
    {
        float t = Mathf.Clamp(intensity, 0.0f, 1.0f);
        Color tint = CoolEdge.Lerp(AmberHighlight, t);
        return MakeMaterial(
            new Color(tint.R, tint.G, tint.B, Mathf.Lerp(0.10f, 0.24f, t)),
            tint,
            Mathf.Lerp(0.7f, 1.2f, t),
            transparency: BaseMaterial3D.TransparencyEnum.Alpha);
    }

    public static StandardMaterial3D Person(ActivityState activity)
    {
        return activity switch
        {
            ActivityState.CommutingToWork => MakeMaterial(new Color(0.16f, 0.60f, 0.86f), new Color(0.16f, 0.60f, 0.86f), 1.15f),
            ActivityState.CommutingToLeisure => MakeMaterial(new Color(0.14f, 0.72f, 0.72f), new Color(0.14f, 0.72f, 0.72f), 1.1f),
            ActivityState.CommutingHome => MakeMaterial(new Color(0.38f, 0.74f, 0.88f), new Color(0.38f, 0.74f, 0.88f), 1.0f),
            _ => MakeMaterial(DimNeutral, DimNeutral, 0.65f),
        };
    }

    public static StandardMaterial3D CarMaterial(int accentIndex)
    {
        Color accent = PaletteColor(accentIndex);
        Color tint = accent.Lerp(CoolEdgeSecondary, 0.58f);
        return MakeMaterial(
            new Color(0.30f, 0.48f, 0.68f, 1.0f),
            tint.Lerp(CoolEdge, 0.38f) * 1.7f,
            3.25f,
            roughness: 0.45f);
    }

    public static StandardMaterial3D RouteHighlight()
    {
        return MakeMaterial(AmberHighlight, AmberHighlight, 2.2f);
    }

    public static StandardMaterial3D TrafficLight(bool isGreen)
    {
        Color active = isGreen ? new Color(0.22f, 0.90f, 0.56f) : new Color(0.95f, 0.18f, 0.16f);
        return MakeMaterial(active, active, 1.8f);
    }

    public static StandardMaterial3D TreeFoliage()
    {
        return MakeMaterial(
            new Color(0.07f, 0.19f, 0.14f),
            TerrainGlow.Lerp(CoolEdgeSecondary, 0.35f) * 1.15f,
            1.65f,
            cullDisabled: true,
            roughness: 0.88f);
    }

    public static StandardMaterial3D Terrain()
    {
        return TerrainSurface();
    }

    private static float ColorDistanceSquared(Color a, Color b)
    {
        float dr = a.R - b.R;
        float dg = a.G - b.G;
        float db = a.B - b.B;
        return dr * dr + dg * dg + db * db;
    }

    private static StandardMaterial3D MakeMaterial(
        Color albedo,
        Color emission,
        float emissionEnergy,
        BaseMaterial3D.TransparencyEnum transparency = BaseMaterial3D.TransparencyEnum.Disabled,
        bool shadeless = true,
        bool cullDisabled = false,
        float roughness = 1.0f)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = albedo,
            EmissionEnabled = true,
            Emission = emission,
            EmissionEnergyMultiplier = emissionEnergy,
            Transparency = transparency,
            ShadingMode = shadeless
                ? BaseMaterial3D.ShadingModeEnum.Unshaded
                : BaseMaterial3D.ShadingModeEnum.PerPixel,
            CullMode = cullDisabled
                ? BaseMaterial3D.CullModeEnum.Disabled
                : BaseMaterial3D.CullModeEnum.Back,
            Roughness = roughness,
        };
    }
}
