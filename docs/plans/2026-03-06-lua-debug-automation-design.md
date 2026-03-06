# Lua Debug Automation Design

**Goal:** Replace the current hardcoded debug-scene flags with a Lua-driven automation mode that can reproduce rendering issues like building flicker through scripted camera movement, waits, screenshots, and visibility toggles.

The current debug mode is useful, but it's hit its ceiling. A couple of booleans and one screenshot path are fine for static captures. They're not enough when the bug depends on camera motion, zoom transitions, or a sequence of actions spread over time.

The design principle here is simple: build a reusable automation host once, but keep the first API surface narrow. The first version should cover the current debug functionality plus the camera controls needed to reproduce the flicker bug. Gameplay scripting can come later, on the same host, without bolting a second system onto the side.

## Architecture

Add a dedicated Lua automation host in C#, created only when automation mode is explicitly requested from the CLI. `--debug-scene` remains the opt-in switch for a non-player automation run, and a new flag like `--debug-script-file <path>` points at a Lua file to execute after the city and camera are ready.

`Main.cs` should stay as the orchestration layer. It parses automation options, generates the city, resolves camera and scene references, creates the Lua host, and ticks it each frame. The Lua host owns script loading, host-function registration, error reporting, and yielded command execution.

This separation matters because camera movement and capture sequencing don't belong in `Main` itself. `Main` should know when automation is running. The host should know how automation behaves.

## Components And Data Flow

`SceneDebugOptions` should stop modelling a fixed set of toggles like hide buildings, hide roads, frame camera, and single capture path. Instead, it should model automation mode itself: enabled or not, optional Lua script file path, and bounded-run helpers like auto-quit if we keep that as a guard rail.

Add a component like `DebugAutomationHost` that loads the Lua script, registers a narrow set of C# callbacks, then advances the script over time from `_Process`. Time-based operations should yield back to the engine rather than block. That's the only reliable way to wait for camera smoothing, redraws, and captures.

The initial Lua API should cover exactly the current debug feature set plus the missing camera controls:

- `scene.hide_buildings(true/false)`
- `scene.hide_roads(true/false)`
- `camera.frame()`
- `camera.pan(x, z)`
- `camera.zoom(value)` or `camera.zoom_by(delta)`
- `camera.rotate(degrees)` if needed for later repro work
- `wait(seconds)`
- `capture(path)`
- `log(message)`
- `quit()` or `quit_after(seconds)`

That gives us one coherent script surface instead of a growing CLI flag zoo. It also keeps the first version intentionally narrow. No gameplay mutation API yet, no assertions yet, no scenario setup yet.

## Script Lifecycle

Scripts should start only after city generation finishes and the camera rig exists in its final ready state. If the script starts too early, camera and scene references become timing-sensitive and the whole thing turns into a Heisenbug machine.

The automation host should run as a simple state machine:

1. Load script file
2. Register host API
3. Start script
4. Execute until the script hits a yielded action (`wait`, maybe `capture`)
5. Resume on later frames until the script exits or calls `quit`

For `capture(path)`, reuse the current screenshot implementation from `Main.cs`, including path resolution and directory creation. There should be one capture path pipeline, not a second debug-only variant.

## Error Handling

The host should fail fast and loudly. If the script file is missing, the Lua code is invalid, or it calls an unknown function, the game should log a `[debug-script]` error with the file path and failure reason, then exit non-zero in automation mode.

That behaviour is important because silent partial execution would make repro work unreliable. If the script says "pan, wait, capture" and only the first step runs, the output is worse than useless because it looks authoritative.

Unknown commands, bad argument counts, and bad argument types should surface as clear script errors. Don't catch and soften them into warnings.

## Verification

Verification needs to prove that Lua automation replaces the current hardcoded debug flow and can reproduce motion-dependent issues.

The baseline commands are still:

- `dotnet build NeonTransit.sln`
- `/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file <script.lua>`

The first acceptance script should cover the old behaviour:

1. hide buildings
2. frame camera
3. wait briefly for camera settle
4. capture screenshot
5. quit

The second acceptance script should cover the new repro path:

1. frame camera
2. wait
3. capture A
4. pan
5. wait
6. zoom
7. wait
8. capture B
9. quit

Success means 3 things:

1. The old debug presentation flow is reproducible from Lua without bespoke CLI flags.
2. Camera motion and waits are scriptable in a bounded run.
3. A script failure exits clearly enough that automation output can be trusted.

## Scope Boundaries

The first version should not expose gameplay setup, ECS mutation, assertions, or arbitrary scene graph access. The host should be designed so that those can be added later, but they don't need to exist now.

The job for this pass is narrower: replace fixed debug flags with Lua automation and give us enough camera control to reproduce the flicker ourselves.
