using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    private CityGenerator _cityGenerator = null!;

    public override void _Ready()
    {
        _cityGenerator = new CityGenerator { Name = "CityGenerator" };
        AddChild(_cityGenerator);

        // Check for --seed CLI argument.
        var args = OS.GetCmdlineUserArgs();
        uint seed = GD.Randi();

        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--seed" && uint.TryParse(args[i + 1], out uint parsedSeed))
            {
                seed = parsedSeed;
                break;
            }
        }

        _cityGenerator.Generate(seed);
    }

    public void RegenerateCity()
    {
        _cityGenerator.Generate(GD.Randi());
    }
}
