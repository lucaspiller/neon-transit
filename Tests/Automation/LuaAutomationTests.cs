using Xunit;

namespace NeonTransit.Tests.Automation;

public sealed class LuaAutomationTests
{
    private const uint StableSeed = 123456;
    private const double VisualThreshold = 0.03;

    private readonly GodotAutomationRunner _runner = new();
    private readonly VisualDiffComparer _comparer = new();

    [Fact]
    public async Task Smoke_script_logs_and_exits_cleanly()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "smoke.lua",
            "smoke",
            StableSeed,
            TimeSpan.FromSeconds(10));

        Assert.Equal(0, result.ExitCode);
        Assert.Contains("[debug-script] lua smoke test", result.Output);
        Assert.Contains("[debug-script] quit requested", result.Output);
    }

    [Fact]
    public async Task Missing_script_exits_non_zero()
    {
        string missingScript = Path.Combine(_runner.RepoRoot, "Tests", "_artifacts", "missing-script", "missing.lua");

        var startInfo = new System.Diagnostics.ProcessStartInfo
        {
            FileName = Environment.GetEnvironmentVariable("GODOT_BIN") ?? "/Applications/Godot_mono.app/Contents/MacOS/Godot",
            WorkingDirectory = _runner.RepoRoot,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        startInfo.ArgumentList.Add("--path");
        startInfo.ArgumentList.Add(".");
        startInfo.ArgumentList.Add("--");
        startInfo.ArgumentList.Add("--seed");
        startInfo.ArgumentList.Add(StableSeed.ToString());
        startInfo.ArgumentList.Add("--debug-scene");
        startInfo.ArgumentList.Add("--debug-script-file");
        startInfo.ArgumentList.Add(missingScript);

        using var process = new System.Diagnostics.Process { StartInfo = startInfo };
        process.Start();
        string stdout = await process.StandardOutput.ReadToEndAsync();
        string stderr = await process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();

        string output = stdout + stderr;
        Assert.NotEqual(0, process.ExitCode);
        Assert.Contains("[debug-script] script file not found", output);
    }

    [Fact]
    public async Task Legacy_wait_script_exits_non_zero()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "legacy-wait.lua",
            "legacy-wait",
            StableSeed,
            TimeSpan.FromSeconds(10));

        Assert.NotEqual(0, result.ExitCode);
        Assert.Contains("wait", result.Output);
    }

    [Fact]
    public async Task Hide_buildings_script_matches_visual_fixture()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "hide-buildings.lua",
            "hide-buildings",
            StableSeed,
            TimeSpan.FromSeconds(10));

        Assert.Equal(0, result.ExitCode);
        AssertVisualMatch(result, "hide-buildings.png", "hide-buildings.png");
    }

    [Fact]
    public async Task Repro_script_matches_visual_fixtures()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "repro.lua",
            "repro",
            StableSeed,
            TimeSpan.FromSeconds(12));

        Assert.Equal(0, result.ExitCode);
        AssertVisualMatch(result, "repro/camera-frame.png", "camera-frame.png");
        AssertVisualMatch(result, "repro/camera-pan.png", "camera-pan.png");
        AssertVisualMatch(result, "repro/camera-zoom.png", "camera-zoom.png");
    }

    [Fact]
    public async Task Flicker_sequence_script_captures_multiple_frames()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "flicker-sequence.lua",
            "flicker-sequence",
            StableSeed,
            TimeSpan.FromSeconds(12));

        Assert.Equal(0, result.ExitCode);
        string firstFrame = Path.Combine(result.OutputDir, "zoom-frame-01.png");
        string laterFrame = Path.Combine(result.OutputDir, "zoom-frame-08.png");

        Assert.True(File.Exists(firstFrame), $"Expected screenshot was not produced: {firstFrame}\n{result.Output}");
        Assert.True(File.Exists(laterFrame), $"Expected screenshot was not produced: {laterFrame}\n{result.Output}");
        Assert.Contains("zoom-frame-01.png", result.Output);
        Assert.Contains("zoom-frame-08.png", result.Output);
    }

    [Fact]
    public async Task Sim_time_wait_script_matches_visual_fixture()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "sim-time.lua",
            "sim-time",
            StableSeed,
            TimeSpan.FromSeconds(10));

        Assert.Equal(0, result.ExitCode);
        AssertVisualMatch(result, "sim-time/sim-time-frame.png", "sim-time-frame.png");
    }

    private void AssertVisualMatch(GodotRunResult result, string fixtureRelativePath, string actualFileName)
    {
        string expectedPath = Path.Combine(_runner.RepoRoot, "Tests", "Fixtures", "Visual", fixtureRelativePath);
        string actualPath = Path.Combine(result.OutputDir, actualFileName);
        string diffPath = Path.Combine(result.ArtifactRoot, "diff", actualFileName);

        Assert.True(File.Exists(actualPath), $"Expected screenshot was not produced: {actualPath}\n{result.Output}");

        VisualComparisonResult comparison = _comparer.Compare(expectedPath, actualPath, diffPath, VisualThreshold);
        Assert.True(
            comparison.Matches,
            $"{comparison.FailureReason}\nexpected={expectedPath}\nactual={actualPath}\ndiff={comparison.DiffPath ?? "<none>"}\n{result.Output}");
    }
}
