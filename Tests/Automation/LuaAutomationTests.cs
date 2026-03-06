using Xunit;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

namespace NeonTransit.Tests.Automation;

public sealed class LuaAutomationTests
{
    private const uint StableSeed = 123456;
    private const double VisualThreshold = 0.03;

    private readonly GodotAutomationRunner _runner = new();
    private readonly VisualDiffComparer _comparer = new();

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
    public async Task Hide_buildings_script_matches_visual_fixture()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "hide-buildings.lua",
            "hide-buildings",
            StableSeed,
            TimeSpan.FromSeconds(10));

        Assert.Equal(0, result.ExitCode);
        AssertVisualMatch(result, "hide-buildings.png", "hide-buildings.png");
        AssertRoadMarkingCoverage(
            Path.Combine(result.OutputDir, "hide-buildings.png"),
            minimumCyanPixels: 50000,
            "hide-buildings should show clearer road-class separation and stronger centre markings.");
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
        AssertRoadMarkingCoverage(
            Path.Combine(result.OutputDir, "camera-frame.png"),
            minimumCyanPixels: 36000,
            "camera-frame should show wider medium roads with more legible lane structure.");
        AssertRoadMarkingCoverage(
            Path.Combine(result.OutputDir, "camera-pan.png"),
            minimumCyanPixels: 36000,
            "camera-pan should preserve the stronger divider treatment while panning.");
        AssertRoadMarkingCoverage(
            Path.Combine(result.OutputDir, "camera-zoom.png"),
            minimumCyanPixels: 247000,
            "camera-zoom should keep the medium-road lane markings legible when zoomed in.");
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
    public async Task Road_clearance_script_reports_zero_violations()
    {
        GodotRunResult result = await _runner.RunScriptAsync(
            "road-clearance.lua",
            "road-clearance",
            StableSeed,
            TimeSpan.FromSeconds(12));

        Assert.Equal(0, result.ExitCode);
        Assert.Contains("[debug-road-clearance] violations=0", result.Output);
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

    private static void AssertRoadMarkingCoverage(string imagePath, int minimumCyanPixels, string expectation)
    {
        using Image<Rgba32> image = Image.Load<Rgba32>(imagePath);
        int cyanPixels = CountCyanRoadPixels(image);

        Assert.True(
            cyanPixels >= minimumCyanPixels,
            $"{expectation}\nimage={imagePath}\ncyanPixels={cyanPixels}\nminimum={minimumCyanPixels}");
    }

    private static int CountCyanRoadPixels(Image<Rgba32> image)
    {
        int count = 0;
        for (int y = 0; y < image.Height; y++)
        {
            for (int x = 0; x < image.Width; x++)
            {
                Rgba32 pixel = image[x, y];
                if (pixel.G > 70 && pixel.B > 90 && pixel.R < 50)
                {
                    count++;
                }
            }
        }

        return count;
    }

}
