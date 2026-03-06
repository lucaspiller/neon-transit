# Lua Debug Automation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace hardcoded debug-scene flags with a Lua-driven automation mode that can move the camera, wait, capture screenshots, toggle visibility, and quit in a bounded run.

**Architecture:** Add a dedicated Lua automation host that runs only in debug automation mode, and keep `Main.cs` as the orchestrator. The host owns script loading, host-function registration, yielded waits, and error reporting, while existing capture and camera code get exposed through a narrow first-pass API.

**Tech Stack:** Godot 4.6, C#, .NET 8, Arch ECS, one embedded Lua runtime package for .NET.

**Design doc:** `docs/plans/2026-03-06-lua-debug-automation-design.md`

---

There is no test project in this repo. For this feature, verification means `dotnet build` plus real debug-scene automation runs with script files and captured screenshots. Don't invent a unit-test harness before the scripting path is actually wired up.

### Task 1: Choose and add the Lua runtime

This task makes the dependency explicit. Don't start building host abstractions until the repo can actually load and run Lua.

**Files:**
- Modify: `NeonTransit.csproj`
- Create: `docs/plans/fixtures/debug-script-smoke.lua`

**Step 1: Pick a concrete Lua package**

Add one Lua runtime package to `NeonTransit.csproj`. The package choice needs to support:
- embedding in .NET 8
- registering host functions or objects from C#
- resumable script execution or a workable coroutine/story for `wait(...)`

MoonSharp is the likely candidate because it's pure managed code and easy to embed. If you choose something else, note why in the commit message or code comments where it matters.

**Step 2: Add a tiny smoke script fixture**

Create `docs/plans/fixtures/debug-script-smoke.lua` with a minimal script like:

```lua
log("lua smoke test")
quit()
```

This file gives the first end-to-end loading target for the host.

**Step 3: Verify**

Run:

```bash
dotnet restore NeonTransit.sln
dotnet build NeonTransit.sln
```

Expected: restore and build succeed with the new package installed.

**Step 4: Commit**

```bash
git add NeonTransit.csproj docs/plans/fixtures/debug-script-smoke.lua
git commit -m "feat: add lua runtime dependency"
```

### Task 2: Replace fixed debug flags with automation-mode options

The CLI needs to describe automation mode itself, not a grab bag of presentation toggles. This task reshapes option parsing before the host exists.

**Files:**
- Modify: `Simulation/SceneDebugOptions.cs`
- Modify: `Main.cs`

**Step 1: Redesign SceneDebugOptions**

Change `SceneDebugOptions` so it models:
- `Enabled`
- `ScriptFilePath`
- `AutoQuitSeconds`
- any minimal compatibility fields you still need temporarily during the migration

Add CLI parsing for a new flag:

```text
--debug-script-file <path>
```

Do not keep building, road, framing, or capture flags as first-class execution behaviour once Lua is in charge.

**Step 2: Update Main to consume the new option shape**

Keep `--debug-scene` as the explicit opt-in switch, but stop scheduling captures or presentation toggles directly from parsed flags. `Main` should only:
- parse options
- generate the city
- apply debug framing if still needed during the migration
- prepare to hand off to the automation host

**Step 3: Verify**

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 5 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-smoke.lua --debug-autoquit 1
```

Expected: build succeeds. The app should start and parse the script path without argument errors, even if the host isn't wired yet.

**Step 4: Commit**

```bash
git add Simulation/SceneDebugOptions.cs Main.cs
git commit -m "refactor: reshape debug mode into automation options"
```

### Task 3: Add the automation host skeleton

This task creates the reusable automation component and wires it into `Main` without exposing the full API yet.

**Files:**
- Create: `DebugAutomationHost.cs`
- Modify: `Main.cs`

**Step 1: Create DebugAutomationHost**

Add a host class that:
- accepts a script file path
- loads the Lua runtime
- registers a basic `log(...)` and `quit()` API
- reports `[debug-script]` errors clearly
- exposes a `Tick(double delta)` method so `Main` can drive it each frame

The host should track simple execution state: not started, running, waiting, failed, complete.

**Step 2: Wire the host into Main**

`Main` should:
- create the host only when automation mode is enabled and a script file is present
- start it after city generation and camera setup
- tick it from `_Process`
- let the host request quit without inventing a second quit path

**Step 3: Verify**

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 5 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-smoke.lua
```

Expected: the game logs `lua smoke test` through the new host and exits cleanly via `quit()`.

**Step 4: Commit**

```bash
git add DebugAutomationHost.cs Main.cs
git commit -m "feat: add lua automation host skeleton"
```

### Task 4: Add yielded waits and shared capture plumbing

The automation host becomes useful once it can wait for camera smoothing and save images through the same path logic the game already uses.

**Files:**
- Modify: `DebugAutomationHost.cs`
- Modify: `Main.cs`

**Step 1: Move screenshot path handling behind a reusable callback**

Extract or expose the existing capture logic from `Main.cs` so the host can call it without duplicating path resolution, directory creation, or save behaviour.

**Step 2: Add `wait(seconds)`**

Implement yielded waiting inside the host. The script should be able to pause for fractional seconds and resume on later `_Process` ticks. Don't use blocking sleep calls.

**Step 3: Add `capture(path)`**

Expose screenshot capture through the host. This should use the shared capture code from Step 1.

**Step 4: Verify**

Replace the smoke script with a fixture script like:

```lua
log("capture test")
wait(0.5)
capture(".codex-task-logs/lua-capture-test.png")
quit()
```

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 8 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-smoke.lua
```

Expected: build succeeds, the script waits, a screenshot file is written, and the app exits cleanly.

**Step 5: Commit**

```bash
git add DebugAutomationHost.cs Main.cs docs/plans/fixtures/debug-script-smoke.lua
git commit -m "feat: add wait and capture to lua automation"
```

### Task 5: Expose scene visibility controls

This task moves the current hide-buildings and hide-roads functionality out of CLI flags and into Lua calls.

**Files:**
- Modify: `DebugAutomationHost.cs`
- Modify: `CityGenerator.cs`
- Modify: `Main.cs`

**Step 1: Add scene visibility callbacks**

Expose host functions:
- `scene.hide_buildings(bool)`
- `scene.hide_roads(bool)`

Implement them by targeting the generated city nodes directly, not by re-running generation with different flags.

**Step 2: Remove fixed flag execution paths**

Delete the old `--debug-hide-buildings` and `--debug-hide-roads` behaviour from `Main`/`SceneDebugOptions` once the Lua path is working.

**Step 3: Verify**

Use a script fixture like:

```lua
scene.hide_buildings(true)
wait(0.2)
capture(".codex-task-logs/lua-hide-buildings.png")
quit()
```

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 8 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-smoke.lua
```

Expected: the screenshot shows roads and terrain with buildings hidden, with no dedicated CLI hide flag involved.

**Step 4: Commit**

```bash
git add DebugAutomationHost.cs CityGenerator.cs Main.cs Simulation/SceneDebugOptions.cs docs/plans/fixtures/debug-script-smoke.lua
git commit -m "feat: move debug visibility toggles into lua"
```

### Task 6: Expose camera controls for repro scripting

This is the key task for the flicker bug. The camera needs a script API that can move through the exact transitions that trigger the issue.

**Files:**
- Modify: `CameraRig.cs`
- Modify: `DebugAutomationHost.cs`

**Step 1: Add explicit camera control methods to CameraRig**

Expose script-friendly methods on `CameraRig`, for example:
- `ApplyDebugFraming()`
- `DebugPan(float x, float z)`
- `DebugZoomTo(float value)` and/or `DebugZoomBy(float delta)`
- `DebugRotate(float degrees)`

These methods should update the same target state the regular camera controls use, so scripted motion follows the same smoothing path as player input.

**Step 2: Register the camera API in Lua**

Expose:
- `camera.frame()`
- `camera.pan(x, z)`
- `camera.zoom(value)` or `camera.zoom_by(delta)`
- `camera.rotate(degrees)`

Don't expose raw camera node access. Keep the API deliberate and bounded.

**Step 3: Verify**

Use a fixture script like:

```lua
camera.frame()
wait(0.5)
capture(".codex-task-logs/lua-camera-a.png")
camera.pan(5, 5)
wait(0.5)
camera.zoom(25)
wait(0.5)
capture(".codex-task-logs/lua-camera-b.png")
quit()
```

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-smoke.lua
```

Expected: both captures are produced and show different camera states from the scripted movement sequence.

**Step 4: Commit**

```bash
git add CameraRig.cs DebugAutomationHost.cs docs/plans/fixtures/debug-script-smoke.lua
git commit -m "feat: add lua camera controls for debug automation"
```

### Task 7: Tighten script error handling and fixtures

Once the happy path works, make the automation output trustworthy by failing loudly on bad scripts and keeping reusable fixture scripts in the repo.

**Files:**
- Modify: `DebugAutomationHost.cs`
- Create: `docs/plans/fixtures/debug-script-repro.lua`
- Create: `docs/plans/fixtures/debug-script-hide-buildings.lua`

**Step 1: Harden error reporting**

Ensure missing script files, syntax errors, bad argument counts, and unknown functions all log clear `[debug-script]` errors and exit non-zero in automation mode.

**Step 2: Add reusable fixture scripts**

Create 2 fixture scripts:
- one for old debug-behaviour replacement
- one for camera-motion repro

Keep them small and readable so they double as API examples.

**Step 3: Verify**

Run:

```bash
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-hide-buildings.lua
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-repro.lua
/opt/homebrew/bin/timeout 5 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/does-not-exist.lua
```

Expected:
- the first 2 runs succeed and produce captures
- the missing-file run logs a clear `[debug-script]` error and exits with failure

**Step 4: Commit**

```bash
git add DebugAutomationHost.cs docs/plans/fixtures/debug-script-repro.lua docs/plans/fixtures/debug-script-hide-buildings.lua
git commit -m "feat: harden lua debug automation scripts"
```

### Task 8: Final verification and cleanup

This is the final pass to make sure the old fixed debug path is gone, the new script path works end to end, and the repo instructions are still accurate.

**Files:**
- Modify: `AGENTS.md`
- Modify: any touched automation files if cleanup is still needed

**Step 1: Update repo instructions**

Replace the old flag-heavy debug examples in `AGENTS.md` with Lua automation examples once the new path is real.

**Step 2: Run final verification**

Run:

```bash
dotnet restore NeonTransit.sln
dotnet build NeonTransit.sln
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-hide-buildings.lua
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-script-file docs/plans/fixtures/debug-script-repro.lua
```

Expected:
- restore and build succeed
- both automation scripts run end to end
- the new repro script is good enough to test camera-dependent flicker directly

**Step 3: Commit**

```bash
git add AGENTS.md NeonTransit.csproj Simulation/SceneDebugOptions.cs Main.cs DebugAutomationHost.cs CameraRig.cs CityGenerator.cs docs/plans/fixtures/debug-script-smoke.lua docs/plans/fixtures/debug-script-hide-buildings.lua docs/plans/fixtures/debug-script-repro.lua
git commit -m "feat: replace debug flags with lua automation"
```
