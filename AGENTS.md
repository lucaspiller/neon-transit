# Repo Notes

This repo is a Godot 4 C# project rooted at the repository root. Keep `project.godot`, `NeonTransit.csproj`, and `NeonTransit.sln` there unless there's a very good reason to restructure it, because Godot and VS Code both get simpler when the project root is boring.

## Layout

- `project.godot`: Godot project entry point
- `NeonTransit.csproj`: C# project for gameplay code
- `NeonTransit.sln`: solution used by `dotnet` and VS Code
- `Main.cs`: minimal root gameplay script
- `scenes/`: Godot scenes
- `.vscode/`: editor tasks and debugger setup
- `docs/plans/`: design and implementation notes

## Verification

Use these commands when changing the C# side of the repo:

```bash
dotnet restore NeonTransit.sln
dotnet build NeonTransit.sln
```

Open the folder in the editor or run it with:

```bash
godot --path .
```

For rendering bugs, use the built-in scene debug mode instead of guessing. It logs terrain/road/building counts, can hide roads or buildings, can force a wider camera framing, can capture a screenshot, and can auto-quit so the run is bounded.

Use the custom flags after `--`, otherwise Godot won't pass them through to `OS.GetCmdlineUserArgs()`.

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --debug-scene \
  --debug-hide-buildings \
  --debug-frame-camera \
  --debug-capture .codex-task-logs/debug-scene.png \
  --debug-autoquit 3
```

Useful variants:

- `--debug-hide-buildings`: isolate terrain and roads
- `--debug-hide-roads`: isolate terrain and buildings
- `--debug-frame-camera`: reset to a wide deterministic view
- `--debug-capture <path>`: save a frame to disk
- `--debug-autoquit <seconds>`: exit cleanly after a bounded run

## Assumptions

Godot and Dotnet are installed on the machine.

VS Code is the primary editor for this repo. Keep the committed `.vscode` tasks useful, small, and project-specific.
