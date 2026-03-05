# Godot C# Repo Setup Design

**Goal:** Set up this repository as a Godot 4 C# project that works cleanly with VS Code and can be validated locally from the .NET side before Godot is installed.

## What we're setting up

The repo is empty, so the simplest path is to make the repository root the Godot project root. That keeps `project.godot`, the C# project, and the solution in one place, which is what Godot expects and what VS Code handles cleanly.

The local verification target is the .NET toolchain, not the editor. `dotnet` is installed, but Godot is not present on `PATH`, so I can prove restore and build work for the C# project, wire up editor tasks, and leave the Godot binary as the only missing runtime dependency.

## Options considered

### Option 1: Godot-first root project

Create a standard Godot project in the repo root, keep a single `.csproj` next to `project.godot`, add a solution file, and use VS Code tasks for restore/build/run.

This is the recommended option. It matches Godot conventions, gives the least friction when the editor is installed later, and is enough to verify the development environment now.

### Option 2: `src/`-based .NET layout with Godot layered on top

Create a more traditional `.NET` repository shape and point Godot back into it.

This works, but it adds path indirection and buys very little for a single game project. It also makes the initial Godot setup more fiddly than it needs to be.

### Option 3: Editor-only bootstrap

Add `.gitignore`, VS Code settings, and a couple of shell docs without creating the Godot project files.

That would keep the repo lightweight, but it wouldn't actually prove the project can restore or build. It's not enough for the stated goal.

## Chosen design

Use the Godot-first root project.

The repo will contain:

- `project.godot` with a minimal Godot 4 C# configuration
- `NeonTransit.csproj` targeting `net8.0` via `Godot.NET.Sdk`
- `NeonTransit.sln` so VS Code and `dotnet` have a clean entry point
- a minimal scene and `Main.cs` script so the project is not empty
- `.vscode/settings.json`, `.vscode/tasks.json`, and `.vscode/launch.json`
- `.gitignore`, `.editorconfig`, and `global.json`
- repo docs under `docs/plans/`
- a root `AGENTS.md` with project-specific instructions

## Verification strategy

Because Godot itself is not installed, the verification target is intentionally narrow and explicit:

1. confirm the installed .NET SDK version
2. restore NuGet packages for the Godot C# project
3. build the project successfully with `dotnet build`
4. confirm the expected repo files exist

If restore/build fail because the chosen Godot SDK package version is wrong, adjust to an available version and rerun. If restore/build pass, the repo is ready from the .NET side and only needs a Godot editor install to open and run the game.
