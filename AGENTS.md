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

If Godot is installed locally, you can then open the folder in the editor or run it with one of these:

```bash
godot --path .
```

## Assumptions

Godot may not be installed on every machine. Treat `dotnet restore` and `dotnet build` as the baseline verification, and report clearly when the only missing piece is the Godot editor/runtime.

VS Code is the primary editor for this repo. Keep the committed `.vscode` tasks useful, small, and project-specific.
