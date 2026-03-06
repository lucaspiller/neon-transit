using System.Diagnostics;
using System.Text;

namespace NeonTransit.Tests.Automation;

internal sealed class GodotAutomationRunner
{
    private const string DefaultGodotBinary = "/Applications/Godot_mono.app/Contents/MacOS/Godot";
    private readonly string _repoRoot;
    private readonly string _godotBinary;

    public GodotAutomationRunner()
    {
        _repoRoot = FindRepoRoot();
        _godotBinary = Environment.GetEnvironmentVariable("GODOT_BIN") ?? DefaultGodotBinary;
    }

    public string RepoRoot => _repoRoot;

    public async Task<GodotRunResult> RunScriptAsync(
        string scriptTemplateRelativePath,
        string artifactName,
        uint seed,
        TimeSpan timeout)
    {
        string artifactsRoot = Path.Combine(_repoRoot, "Tests", "_artifacts", artifactName);
        if (Directory.Exists(artifactsRoot))
        {
            Directory.Delete(artifactsRoot, recursive: true);
        }

        Directory.CreateDirectory(artifactsRoot);
        string outputDir = Path.Combine(artifactsRoot, "actual");
        Directory.CreateDirectory(outputDir);

        string scriptTemplatePath = Path.Combine(_repoRoot, "Tests", "Fixtures", "Scripts", scriptTemplateRelativePath);
        string scriptContents = await File.ReadAllTextAsync(scriptTemplatePath);
        string escapedOutputDir = outputDir.Replace("\\", "\\\\").Replace("\"", "\\\"");
        string generatedScriptPath = Path.Combine(artifactsRoot, Path.GetFileName(scriptTemplateRelativePath));
        await File.WriteAllTextAsync(
            generatedScriptPath,
            scriptContents.Replace("{{OUTPUT_DIR}}", escapedOutputDir));

        var startInfo = new ProcessStartInfo
        {
            FileName = _godotBinary,
            WorkingDirectory = _repoRoot,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        startInfo.ArgumentList.Add("--path");
        startInfo.ArgumentList.Add(".");
        startInfo.ArgumentList.Add("--");
        startInfo.ArgumentList.Add("--seed");
        startInfo.ArgumentList.Add(seed.ToString());
        startInfo.ArgumentList.Add("--debug-scene");
        startInfo.ArgumentList.Add("--debug-script-file");
        startInfo.ArgumentList.Add(generatedScriptPath);

        using var process = new Process { StartInfo = startInfo };
        var output = new StringBuilder();
        process.OutputDataReceived += (_, args) =>
        {
            if (args.Data != null)
            {
                output.AppendLine(args.Data);
            }
        };
        process.ErrorDataReceived += (_, args) =>
        {
            if (args.Data != null)
            {
                output.AppendLine(args.Data);
            }
        };

        if (!process.Start())
        {
            throw new InvalidOperationException($"Failed to start Godot at {_godotBinary}.");
        }

        process.BeginOutputReadLine();
        process.BeginErrorReadLine();

        using var timeoutCts = new CancellationTokenSource(timeout);
        try
        {
            await process.WaitForExitAsync(timeoutCts.Token);
        }
        catch (OperationCanceledException)
        {
            try
            {
                process.Kill(entireProcessTree: true);
            }
            catch
            {
                // Ignore cleanup failures, the timeout is already the primary failure.
            }

            throw new TimeoutException(
                $"Godot automation timed out after {timeout.TotalSeconds:0.##}s.\n{output}");
        }

        return new GodotRunResult(process.ExitCode, output.ToString(), artifactsRoot, outputDir);
    }

    private static string FindRepoRoot()
    {
        string? current = AppContext.BaseDirectory;
        while (!string.IsNullOrEmpty(current))
        {
            if (File.Exists(Path.Combine(current, "NeonTransit.sln")))
            {
                return current;
            }

            current = Directory.GetParent(current)?.FullName;
        }

        throw new DirectoryNotFoundException("Could not locate repository root from test base directory.");
    }
}

internal sealed record GodotRunResult(int ExitCode, string Output, string ArtifactRoot, string OutputDir);
