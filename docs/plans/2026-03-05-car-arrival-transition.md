# Car Arrival Transition Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make driving arrivals feel intentional by having cars stop briefly, then convert the traveler into a short walking approach to the destination building.

**Architecture:** Keep the existing single-entity person/car model. Add a small transient component for the stopped-at-curb phase, convert completed driving routes into walking routes after a short dwell, and hide pedestrian visuals while the entity still has a car.

**Tech Stack:** Godot 4, C#, Arch ECS

---

### Task 1: Add curb-exit simulation state

**Files:**
- Modify: `Simulation/Components.cs`

Add a transient component for the post-drive pause before a person starts walking.

### Task 2: Stop cars at the road edge

**Files:**
- Modify: `Simulation/Systems/TrafficSystem.cs`

When a driving route completes, keep the entity at the end of the last road segment instead of snapping directly to the building position.

### Task 3: Convert stopped drivers into walkers

**Files:**
- Modify: `Simulation/Systems/MovementSystem.cs`

Add a short dwell timer, remove the car after that delay, and convert the route to a walking leg that continues to the same destination.

### Task 4: Hide pedestrians while they are in cars

**Files:**
- Modify: `Simulation/Systems/RenderSyncSystem.cs`

Render person capsules only for entities without `Car`, so the walk-in becomes visible as a real transition.

### Task 5: Verify

**Files:**
- None

Run:
- `dotnet build NeonTransit.sln`
- `/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-autoquit 3`
