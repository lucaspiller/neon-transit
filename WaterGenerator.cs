using Godot;

namespace NeonTransit;

public static class WaterGenerator
{
    public static MeshInstance3D Generate(float terrainSize, float waterLevel)
    {
        var planeMesh = new PlaneMesh
        {
            Size = new Vector2(terrainSize, terrainSize),
        };

        var material = new StandardMaterial3D
        {
            AlbedoColor = new Color(0.02f, 0.06f, 0.14f, 0.7f),
            Emission = new Color(0.03f, 0.10f, 0.22f),
            EmissionEnabled = true,
            EmissionEnergyMultiplier = 0.8f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            CullMode = BaseMaterial3D.CullModeEnum.Disabled,
            Roughness = 0.15f,
            Metallic = 0.3f,
        };

        return new MeshInstance3D
        {
            Name = "Water",
            Mesh = planeMesh,
            MaterialOverride = material,
            Position = new Vector3(0f, waterLevel, 0f),
        };
    }
}
