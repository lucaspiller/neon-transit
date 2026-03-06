# Tests Notes

The `Tests/` project is an integration-heavy suite for Lua automation and visual regression. Most tests boot the real Godot app, run a Lua script with a fixed seed, and inspect the result.

## How To Run

Restore and run the full suite with:

```bash
dotnet restore NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj
```

If Godot is not at the default macOS path, set `GODOT_BIN` first:

```bash
export GODOT_BIN=/path/to/Godot
dotnet test Tests/NeonTransit.Tests.csproj
```

## Visual Failures

Visual tests write artifacts under `Tests/_artifacts/`. Each failing run should leave:

- the actual image
- the expected image copy
- a diff image

When a screenshot test fails, don't blindly update fixtures. Compare the old and new outputs first, decide whether the change is intentional, then either update the fixture or treat it as a regression.

## Fixture Updates

Fixtures live under `Tests/Fixtures/Visual/`. If you intentionally change rendering, regenerate the matching screenshots with the same seed and script, then replace the fixture files in a separate commit if possible.

## Script Templates

Test scripts live under `Tests/Fixtures/Scripts/`. They are templates, not final scripts. The test runner rewrites `{{OUTPUT_DIR}}` with a per-test artifact directory before launching Godot.
