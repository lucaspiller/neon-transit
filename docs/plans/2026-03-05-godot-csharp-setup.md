# Godot C# Repo Setup Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Bootstrap this empty repository into a Godot 4 C# project that restores and builds with `dotnet`, works with VS Code, and includes a root `AGENTS.md`.

**Architecture:** Keep the repository root as the Godot project root. Use one C# project and one solution file, then add the smallest possible Godot scene/script pair so the setup is real rather than theoretical. Verification is done through `dotnet` because Godot is not installed locally.

**Tech Stack:** Godot 4 project files, C# with `Godot.NET.Sdk`, .NET SDK 10 targeting `net8.0`, VS Code workspace configuration, NuGet restore/build.

---

### Task 1: Create the repository documentation baseline

**Files:**
- Create: `docs/plans/2026-03-05-godot-csharp-setup-design.md`
- Create: `docs/plans/2026-03-05-godot-csharp-setup.md`

**Step 1: Write the design doc**

Document the approved setup: root-level Godot project, C# project, VS Code config, and verification scope limited to the .NET side.

**Step 2: Write the implementation plan**

Document the exact files to create, the verification commands to run, and the assumption that Godot itself is not installed yet.

**Step 3: Verify the docs exist**

Run: `rg --files docs/plans`
Expected: both planning documents are listed.

### Task 2: Scaffold the C# project and solution

**Files:**
- Create: `NeonTransit.csproj`
- Create: `NeonTransit.sln`
- Create: `Main.cs`

**Step 1: Generate the .NET baseline**

Run: `dotnet new classlib -n NeonTransit -o . --framework net8.0`

**Step 2: Generate the solution**

Run: `dotnet new sln -n NeonTransit`

**Step 3: Add the project to the solution**

Run: `dotnet sln NeonTransit.sln add NeonTransit.csproj`

**Step 4: Replace the generated class**

Delete the template class and add a minimal Godot `Node2D` entry script.

### Task 3: Convert the project into a Godot C# project

**Files:**
- Modify: `NeonTransit.csproj`
- Create: `project.godot`
- Create: `scenes/Main.tscn`
- Create: `icon.svg`

**Step 1: Configure the Godot SDK**

Set the project SDK to `Godot.NET.Sdk` and keep `TargetFramework` on `net8.0`.

**Step 2: Add the Godot project file**

Create a minimal `project.godot` that points to `res://scenes/Main.tscn` and sets the assembly name to `NeonTransit`.

**Step 3: Add a minimal scene**

Create a `Node2D` scene that references `Main.cs`.

### Task 4: Add editor and repo configuration

**Files:**
- Create: `.gitignore`
- Create: `.editorconfig`
- Create: `global.json`
- Create: `.vscode/settings.json`
- Create: `.vscode/tasks.json`
- Create: `.vscode/launch.json`

**Step 1: Add ignore rules**

Ignore Godot cache folders, .NET build outputs, macOS metadata, and VS Code local artefacts that shouldn't be committed.

**Step 2: Add editor defaults**

Configure line endings, whitespace, and C# formatting defaults.

**Step 3: Add VS Code tasks**

Provide tasks for restore, build, and launching Godot once it's installed.

### Task 5: Add project guidance for future sessions

**Files:**
- Create: `AGENTS.md`

**Step 1: Write project-specific instructions**

Describe the repo layout, the verification commands, the assumption that Godot may not be installed on every machine, and the expected workflow for C# plus VS Code.

### Task 6: Verify the environment claims

**Files:**
- Verify: `NeonTransit.csproj`
- Verify: `NeonTransit.sln`
- Verify: `project.godot`

**Step 1: Confirm the installed SDK**

Run: `dotnet --version`
Expected: a concrete installed SDK version.

**Step 2: Restore packages**

Run: `dotnet restore NeonTransit.sln`
Expected: restore completes without errors.

**Step 3: Build the project**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds with exit code `0`.

**Step 4: Check Godot availability**

Run: `godot --version || godot4 --version || /Applications/Godot.app/Contents/MacOS/Godot --version`
Expected: if absent, report clearly that Godot is the remaining missing dependency.
