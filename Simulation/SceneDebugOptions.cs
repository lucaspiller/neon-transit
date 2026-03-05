namespace NeonTransit.Simulation;

public readonly record struct SceneDebugOptions(
    bool Enabled,
    bool HideBuildings,
    bool HideRoads,
    bool ApplyDebugFraming,
    string? CapturePath,
    double AutoQuitSeconds)
{
    public static SceneDebugOptions Disabled => new(
        Enabled: false,
        HideBuildings: false,
        HideRoads: false,
        ApplyDebugFraming: false,
        CapturePath: null,
        AutoQuitSeconds: 0.0);

    public static SceneDebugOptions Parse(string[] args)
    {
        bool enabled = false;
        bool hideBuildings = false;
        bool hideRoads = false;
        bool applyDebugFraming = false;
        string? capturePath = null;
        double autoQuitSeconds = 0.0;

        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--debug-scene":
                    enabled = true;
                    break;
                case "--debug-hide-buildings":
                    enabled = true;
                    hideBuildings = true;
                    break;
                case "--debug-hide-roads":
                    enabled = true;
                    hideRoads = true;
                    break;
                case "--debug-frame-camera":
                    enabled = true;
                    applyDebugFraming = true;
                    break;
                case "--debug-capture" when i + 1 < args.Length:
                    enabled = true;
                    capturePath = args[++i];
                    break;
                case "--debug-autoquit" when i + 1 < args.Length
                    && double.TryParse(args[i + 1], out double parsedSeconds):
                    enabled = true;
                    autoQuitSeconds = parsedSeconds;
                    i++;
                    break;
            }
        }

        return new SceneDebugOptions(
            Enabled: enabled,
            HideBuildings: hideBuildings,
            HideRoads: hideRoads,
            ApplyDebugFraming: applyDebugFraming,
            CapturePath: capturePath,
            AutoQuitSeconds: autoQuitSeconds);
    }
}
