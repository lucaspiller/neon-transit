namespace NeonTransit.Simulation;

public readonly record struct SceneDebugOptions(
    bool Enabled,
    string? ScriptFilePath,
    double AutoQuitSeconds)
{
    public static SceneDebugOptions Disabled => new(
        Enabled: false,
        ScriptFilePath: null,
        AutoQuitSeconds: 0.0);

    public static SceneDebugOptions Parse(string[] args)
    {
        bool enabled = false;
        string? scriptFilePath = null;
        double autoQuitSeconds = 0.0;

        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--debug-scene":
                    enabled = true;
                    break;
                case "--debug-script-file" when i + 1 < args.Length:
                    enabled = true;
                    scriptFilePath = args[++i];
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
            ScriptFilePath: scriptFilePath,
            AutoQuitSeconds: autoQuitSeconds);
    }
}
