# Lua Automation

Lua automation is now the main way to drive bounded game runs for rendering checks and, increasingly, gameplay tests. The core idea is simple: boot the game in automation mode, run a Lua script against a narrow host API, and treat the result as a test artifact instead of an ad-hoc debug session.

The first version is intentionally small. Scripts can move the camera, toggle scene layers, wait by render frame or simulation time, capture screenshots, and quit. Assertions are not exposed yet. For now, behaviour checks come from process exit codes, logs, and screenshot comparison.

## Running A Script

Use the custom flags after `--`, otherwise Godot won't pass them through to `OS.GetCmdlineUserArgs()`.

```bash
/opt/homebrew/bin/timeout 15 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --seed 123456 \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-repro.lua \
  --debug-autoquit 10
```

`--debug-scene` is now better thought of as automation mode. It enables bounded runs, structured script failures, and predictable output handling.

## Lua API

The current host API is deliberately narrow:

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

The camera methods use the same target state as the player controls. That matters because repro scripts should exercise the same smoothing and interpolation path the player sees, not a teleported debug-only camera.

## Writing Scripts

Keep scripts small and explicit. The useful pattern is usually: move something, wait long enough for the engine to settle, capture, then either continue or quit.

```lua
camera.frame()
wait_sim_time(1.0)
capture(".codex-task-logs/frame.png")
camera.zoom(25)
wait_sim_time(1.5)
capture(".codex-task-logs/zoomed.png")
quit()
```

Use `wait_sim_time(seconds)` when you want deterministic gameplay state progression. Use `wait_frames(count)` when you want to sample a particular point during a camera transition or while the simulation is paused.

For motion bugs like flicker during zoom or pan, `wait_frames(count)` is usually the better tool. It lets you sample specific frames during the transition instead of guessing with a wall-clock delay.

## Visual Tests

The test suite treats Lua scripts as integration tests. A test run boots Godot with a fixed seed, renders one or more screenshots, and compares them against known-good fixtures under `Tests/Fixtures/Visual/`.

Image comparison is fuzzy, but only slightly. The current threshold uses normalised RMSE with a default ceiling of `0.03`. That's tight enough to catch meaningful visual drift, but loose enough to survive small renderer noise between identical seeded runs on the same machine.

When a visual test fails, treat it as a review gate:

1. inspect the expected image
2. inspect the new image
3. inspect the generated diff
4. decide whether the output is an intentional improvement or a regression

If the new output is correct, update the fixture. If it isn't, fix the game or the script.

## Fixtures

There are 2 kinds of Lua scripts in the repo:

- `docs/plans/fixtures/`: manual examples for local automation runs
- `Tests/Fixtures/Scripts/`: scripted test inputs used by `dotnet test`

Keep them separate. The docs fixtures are for humans. The test fixtures are for deterministic suite runs and may use template placeholders for artifact paths.

## Current Limits

Lua does not expose gameplay assertions, ECS mutation, or general scene graph access yet. That's on purpose. The current job is to make automation trustworthy and easy to extend.

The next logical surface area is assertion support and a couple of higher-level helpers for reproducible camera settling. Until then, simulation-time waits, frame waits, and visual comparisons are the practical toolset.
