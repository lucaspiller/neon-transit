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
dotnet test Tests/NeonTransit.Tests.csproj
```

Open the folder in the editor or run it with:

```bash
godot --path .
```

For rendering bugs, use the built-in scene automation mode instead of guessing. It logs terrain/road/building counts, loads a Lua script, and can auto-quit so the run is bounded. The full scripting and test-suite workflow is documented in `docs/lua-automation.md`.

Use the custom flags after `--`, otherwise Godot won't pass them through to `OS.GetCmdlineUserArgs()`.

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-repro.lua \
  --debug-autoquit 3
```

Useful fixtures:

- `docs/plans/fixtures/debug-script-hide-buildings.lua`: isolate terrain and roads
- `docs/plans/fixtures/debug-script-repro.lua`: frame, pan, zoom, and capture a repro sequence
- `docs/plans/fixtures/debug-script-flicker-repro.lua`: capture a short frame-by-frame zoom sequence for flicker investigation
- `--debug-autoquit <seconds>`: exit cleanly after a bounded run

The Lua API currently exposes:

- `log(message)`
- `wait_frames(count)`
- `wait_sim_time(seconds)`
- `capture(path)`
- `quit()`
- `scene.hide_buildings(hidden)`
- `scene.hide_roads(hidden)`
- `camera.frame()`
- `camera.pan(x, z)`
- `camera.zoom(value)`
- `camera.zoom_by(delta)`
- `camera.rotate(degrees)`
- `profile(tag)`

For suite-driven automation, use `Tests/AGENTS.md` and `dotnet test Tests/NeonTransit.Tests.csproj`. Visual tests compare captured screenshots against fixtures under `Tests/Fixtures/Visual/`.

## GPU Performance Debugging

For zoomed-out or rendering-heavy slowdowns, measure first. In this project the quickest route is the bounded Lua automation path plus Godot's built-in `Performance` monitors, not blind scene edits.

Use the debugger/visual profiler if you're in the editor. For headless or reproducible runs, use `--debug-scene` with a Lua script that settles the camera, then call `profile(tag)` from the script to log FPS, process time, visible objects, primitives, and draw calls at a known camera state.

The `profile(tag)` hook logs counts for pedestrian paths, people visuals, car visuals, traffic lights, and congestion overlays. That's the fastest way to work out whether the cost is roads, buildings, simulation visuals, or something else.

Godot also ships `--gpu-profile`, and it's worth trying, but don't assume it'll be useful on every backend. On this machine with Metal it reported `0.0ms`, so the `Performance` monitors were the reliable source.

## Assumptions

Godot and Dotnet are installed on the machine.

VS Code is the primary editor for this repo. Keep the committed `.vscode` tasks useful, small, and project-specific.
