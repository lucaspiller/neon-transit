using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    private CityGenerator _cityGenerator = null!;
    private CityUI _ui = null!;
    private uint _currentSeed;

    public override void _Ready()
    {
        // Camera rig is added via the scene file.

        _cityGenerator = new CityGenerator { Name = "CityGenerator" };
        AddChild(_cityGenerator);

        _ui = new CityUI { Name = "UI" };
        _ui.GenerateRequested += OnGenerateRequested;
        AddChild(_ui);

        // Check for --seed CLI argument.
        var args = OS.GetCmdlineUserArgs();
        _currentSeed = GD.Randi();

        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--seed" && uint.TryParse(args[i + 1], out uint parsedSeed))
            {
                _currentSeed = parsedSeed;
                break;
            }
        }

        GenerateCity(_currentSeed);
    }

    private void OnGenerateRequested()
    {
        GenerateCity(GD.Randi());
    }

    private void GenerateCity(uint seed)
    {
        _currentSeed = seed;
        _ui.SetGenerating(true);
        _cityGenerator.Generate(seed);
        _ui.ShowSeed(seed);
        _ui.SetGenerating(false);
    }
}
