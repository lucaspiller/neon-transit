# Traffic And Road Readability Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make current `small` and `medium` roads visually distinct, tighten car-following and overtaking rules, add simplified directional traffic lights, simplify pedestrian crossings to one per approach, and enforce minimum intersection spacing on the final resolved topology.

**Architecture:** Keep the current road taxonomy, but push the distinction through the full stack. Road generation owns cross-section and lane metadata, graph construction carries that into the simulation layer, traffic rules read those capabilities instead of hard-coded lane counts, and junction control is derived from corridor geometry rather than a full conflict solver. Intersection spacing and crossing generation must move to the resolved-topology stage so the final visible junction set stays readable.

**Tech Stack:** Godot 4 C#, Arch ECS, xUnit, Lua/Godot visual automation, existing stable-seed screenshot fixtures under `Tests/Fixtures/Visual/`.

---

## Progress

- [ ] Task 1: Introduce explicit road-class metadata and graph capabilities
- [ ] Task 2: Render `small` vs `medium` roads with clearer lane spacing and markings
- [ ] Task 3: Add per-car driving traits at spawn time
- [ ] Task 4: Replace fixed following logic with gap-based speed control
- [ ] Task 5: Restrict overtaking to same-direction multi-lane roads and merge back safely
- [ ] Task 6: Add intersection caution based on lights and cross traffic
- [ ] Task 7: Replace node-level traffic lights with corridor-based directional phases and visuals
- [ ] Task 8: Rebuild pedestrian crossings per approach instead of all-to-all junction links
- [ ] Task 9: Enforce minimum spacing on the final planarised intersection set
- [ ] Task 10: Refresh stable-seed fixtures and run full verification

---

### Task 1: Introduce explicit road-class metadata and graph capabilities

This task makes the rest of the plan easier. Right now a lot of traffic behaviour is inferred indirectly from lane counts or arterial flags. We want one place that says what a road can do.

**Files:**
- Modify: `OrganicRoadGenerator.cs`
- Modify: `Simulation/RoadGraph.cs`
- Modify: `Simulation/RoadGraphBuilder.cs`
- Add: `Simulation/RoadNetworkModel.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Add: `Tests/GodotStubs.cs`
- Test: `Tests/RoadGraphBuilderTests.cs`

**Step 1: Write the failing test**

Create `Tests/RoadGraphBuilderTests.cs` with a test that builds a tiny organic network containing one local road and one arterial road, then asserts:

- local edge reports 1 lane per direction and `OvertakingAllowed == false`
- arterial edge reports 2 lanes per direction and `OvertakingAllowed == true`
- road class is carried into the graph

**Step 2: Run test to verify it fails**

Run:

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~RoadGraphBuilderTests" -v m
```

Expected: failure because the graph does not expose the required metadata yet.

**Step 3: Write minimal implementation**

Add a small road-class enum or equivalent metadata so the graph exposes:

- `RoadClass`
- `LanesPerDirection`
- `OvertakingAllowed`
- any width/visual capability needed later

Keep the mapping simple:

- local -> `Small`
- arterial -> `Medium`

**Step 4: Run test to verify it passes**

Run the targeted test again and make sure it passes.

**Step 5: Commit**

```bash
git add Tests/RoadGraphBuilderTests.cs Tests/NeonTransit.Tests.csproj Tests/GodotStubs.cs Simulation/RoadGraph.cs Simulation/RoadGraphBuilder.cs Simulation/RoadNetworkModel.cs OrganicRoadGenerator.cs docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Add explicit road class metadata to road graph"
```

### Task 2: Render `small` vs `medium` roads with clearer lane spacing and markings

This is the first visible part of the plan. The point is not just prettier roads, it is that the scene should finally explain why overtaking happens on one road and not another.

**Files:**
- Modify: `OrganicRoadGenerator.cs`
- Modify: `NeonMaterials.cs`
- Modify: `Simulation/RoadNetworkModel.cs`
- Test: `Tests/Automation/LuaAutomationTests.cs`
- Fixture: `Tests/Fixtures/Visual/hide-buildings.png`
- Fixture: `Tests/Fixtures/Visual/repro/*.png`

**Step 1: Write the failing visual expectation**

Add a focused assertion or comment in `Tests/Automation/LuaAutomationTests.cs` around the existing stable-seed captures for:

- wider `medium` roads
- more legible lane dividers
- larger separation between opposing directions

Use the existing hide-buildings and repro captures rather than inventing a second visual harness.

**Step 2: Run the relevant automation tests to watch them fail against the old look**

Run:

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~Hide_buildings_script_matches_visual_fixture|FullyQualifiedName~Repro_script_matches_visual_fixtures" -v m
```

Expected: visual diffs against the old fixtures.

**Step 3: Write minimal implementation**

Update road mesh generation so:

- `Small` roads render narrower with only a centre divider
- `Medium` roads render wider
- `Medium` roads get internal dashed lane dividers per direction
- centre separation is painted and stronger than today
- opposing lanes are spaced far enough apart that cars no longer appear to brush past each other

Keep the surface model simple. No physical median in this pass.

**Step 4: Refresh the fixtures and rerun the targeted automation tests**

Use the stable-seed captures to refresh the expected screenshots, then rerun the targeted tests.

**Step 5: Commit**

```bash
git add OrganicRoadGenerator.cs NeonMaterials.cs Simulation/RoadNetworkModel.cs Tests/Automation/LuaAutomationTests.cs Tests/Fixtures/Visual/hide-buildings.png Tests/Fixtures/Visual/repro docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Make small and medium roads visually distinct"
```

### Task 3: Add per-car driving traits at spawn time

The traffic system needs a tiny bit of individuality before the speed-control changes will read properly. Keep the spread narrow.

**Files:**
- Modify: `Simulation/Components.cs`
- Add: `Simulation/CarSpawnTraits.cs`
- Modify: `Simulation/Systems/CarSpawnSystem.cs`
- Modify: `Simulation/SimulationManager.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Test: `Tests/CarSpawnSystemTests.cs`

**Step 1: Write the failing test**

Add `Tests/CarSpawnSystemTests.cs` with a test that spawns a few cars and asserts each car gets:

- a preferred cruise multiplier near `1.0`
- an acceleration multiplier near `1.0`
- a comfort-gap multiplier near `1.0`

Also assert the spread is deterministic for a stable seed and does not exceed a small bound.

**Step 2: Run test to verify it fails**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~CarSpawnSystemTests" -v m
```

Expected: failure because the `Car` component does not carry these traits yet.

**Step 3: Write minimal implementation**

Extend `Car` with 3 subtle trait fields and initialise them in `CarSpawnSystem.cs`. Keep the ranges tight, for example:

- cruise multiplier around `0.92` to `1.08`
- acceleration multiplier around `0.9` to `1.1`
- comfort-gap multiplier around `0.9` to `1.1`

Use seeded randomness only.

**Step 4: Run test to verify it passes**

Rerun the targeted test.

**Step 5: Commit**

```bash
git add Simulation/Components.cs Simulation/CarSpawnTraits.cs Simulation/Systems/CarSpawnSystem.cs Simulation/SimulationManager.cs Tests/NeonTransit.Tests.csproj Tests/CarSpawnSystemTests.cs docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Add subtle per-car driving traits"
```

### Task 4: Replace fixed following logic with gap-based speed control

This is the core of “cars should not touch.” Do not fold overtaking and junction caution into this task yet.

**Files:**
- Modify: `Simulation/Systems/TrafficSystem.cs`
- Add: `Simulation/TrafficFollowingModel.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Test: `Tests/TrafficSystemTests.cs`

**Step 1: Write the failing test**

Add `Tests/TrafficSystemTests.cs` coverage for:

- stopped cars keep a minimum standstill gap
- moving cars back off according to a time-gap rule
- a follower does not overlap the lead car position after several ticks

Use a tiny synthetic graph with one edge and 2 cars on it.

**Step 2: Run test to verify it fails**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~TrafficSystemTests" -v m
```

Expected: failure because `TrafficSystem` still uses the old fixed `FollowDistance` rule.

**Step 3: Write minimal implementation**

Refactor `TrafficSystem` so target speed is reduced from:

- minimum standstill gap
- desired time gap
- lead-car speed

Use the new per-car comfort-gap multiplier in the calculation. Keep the implementation conservative and easy to read.

**Step 4: Run test to verify it passes**

Rerun the targeted test.

**Step 5: Commit**

```bash
git add Simulation/Systems/TrafficSystem.cs Simulation/TrafficFollowingModel.cs Tests/NeonTransit.Tests.csproj Tests/TrafficSystemTests.cs docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Use gap-based following distance for traffic"
```

### Task 5: Restrict overtaking to same-direction multi-lane roads and merge back safely

This task fixes 3 symptoms at once: wrong-road overtaking, getting stranded in the passing lane, and unsafe passes that ignore merge-back constraints.

**Files:**
- Modify: `Simulation/Systems/TrafficSystem.cs`
- Modify: `Simulation/Components.cs`
- Modify: `Simulation/CarSpawnTraits.cs`
- Add: `Simulation/TrafficLaneChangeModel.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Test: `Tests/TrafficSystemTests.cs`

**Step 1: Write the failing tests**

Extend `Tests/TrafficSystemTests.cs` with cases for:

- no overtaking on `Small` roads
- overtaking allowed on `Medium` roads only if an adjacent same-direction lane exists
- a passing car merges back when clear
- no pass if there is insufficient space to return before an intersection or obstacle cluster

**Step 2: Run tests to verify they fail**

Run the same targeted `TrafficSystemTests` command and confirm the new cases fail for the expected reasons.

**Step 3: Write minimal implementation**

Update `TrafficSystem.cs` so:

- lane changes only happen on edges with `OvertakingAllowed == true`
- overtaking only considers same-direction lanes
- the passing lane is temporary, not a new permanent lane choice
- merge-back uses a simple “return when clear and not blocked” rule
- the pass is vetoed if the remaining safe merge-back distance is too short

Avoid adding lane-level turn logic in this task.

**Step 4: Run tests to verify they pass**

Rerun the targeted `TrafficSystemTests`.

**Step 5: Commit**

```bash
git add Simulation/Systems/TrafficSystem.cs Simulation/Components.cs Simulation/CarSpawnTraits.cs Simulation/TrafficLaneChangeModel.cs Tests/NeonTransit.Tests.csproj Tests/TrafficSystemTests.cs docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Constrain overtaking to safe same-direction lane changes"
```

### Task 6: Add intersection caution based on lights and cross traffic

Cars should only slow when the upcoming node actually deserves caution.

**Files:**
- Modify: `Simulation/Systems/TrafficSystem.cs`
- Modify: `Simulation/RoadGraph.cs`
- Modify: `Simulation/RoadGraphBuilder.cs`
- Add: `Simulation/TrafficIntersectionCautionModel.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Test: `Tests/TrafficSystemTests.cs`

**Step 1: Write the failing tests**

Add cases for:

- no slowdown on trivial uncontested nodes
- slowdown on signalised intersections
- slowdown on unsignalised intersections with genuine cross traffic

You will probably need a tiny helper on `RoadGraph` to expose junction conflict metadata cleanly.

**Step 2: Run tests to verify they fail**

Run the targeted `TrafficSystemTests` command.

**Step 3: Write minimal implementation**

Teach `TrafficSystem` to enter an approach-caution state only when:

- the upcoming node is signalised, or
- the upcoming node has cross traffic that can conflict with the current movement

Use a simple speed cap on approach. Do not add full turn modelling.

**Step 4: Run tests to verify they pass**

Rerun the targeted tests.

**Step 5: Commit**

```bash
git add Simulation/Systems/TrafficSystem.cs Simulation/RoadGraph.cs Simulation/RoadGraphBuilder.cs Simulation/TrafficIntersectionCautionModel.cs Tests/NeonTransit.Tests.csproj Tests/TrafficSystemTests.cs docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Slow cars only for controlled or conflicting intersections"
```

### Task 7: Replace node-level traffic lights with corridor-based directional phases and visuals

This is the control-model and renderer pass together. Keep it narrow: 2 phases per intersection, grouped by corridor.

**Files:**
- Modify: `Simulation/Systems/TrafficLightController.cs`
- Modify: `Simulation/TrafficLightRenderer.cs`
- Modify: `Simulation/RoadGraphBuilder.cs`
- Modify: `Simulation/SimulationManager.cs`
- Modify: `CameraRig.cs`
- Modify: `Main.cs`
- Modify: `NeonMaterials.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Test: `Tests/TrafficLightControllerTests.cs`
- Test: `Tests/Automation/LuaAutomationTests.cs`
- Fixture Script: `Tests/Fixtures/Scripts/repro.lua`
- Fixture Script: `Tests/Fixtures/Scripts/flicker-sequence.lua`

**Step 1: Write the failing tests**

Add `Tests/TrafficLightControllerTests.cs` coverage for:

- 4-way corridor grouping becomes 2 phases
- opposite approaches in the same corridor are green together
- T-junction through corridor wins the main phase
- `IsGreen(...)` is evaluated per incoming approach, not per node blob

**Step 2: Run tests to verify they fail**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~TrafficLightControllerTests" -v m
```

Expected: failure because the controller still stores one `GreenGroup` per node and infers only horizontal vs vertical.

**Step 3: Write minimal implementation**

Refactor lights so:

- incoming approaches are assigned to 1 of 2 corridor groups
- controller cycles corridor groups, with optional all-red buffer if it fits cleanly
- renderer creates one light visual per controlled approach rather than one sphere per node
- light placement sits near the stop line and slightly outside the road body

Do not add protected turns or per-lane arrows.

**Step 4: Run tests and stable-seed automation**

Run the targeted unit tests plus:

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~Repro_script_matches_visual_fixtures" -v m
```

Refresh fixtures if the stable-seed visual output changed as intended.

**Step 5: Commit**

```bash
git add Simulation/Systems/TrafficLightController.cs Simulation/TrafficLightRenderer.cs Simulation/RoadGraphBuilder.cs Simulation/SimulationManager.cs CameraRig.cs Main.cs NeonMaterials.cs Tests/NeonTransit.Tests.csproj Tests/TrafficLightControllerTests.cs Tests/Automation/LuaAutomationTests.cs Tests/Fixtures/Scripts/repro.lua Tests/Fixtures/Scripts/flicker-sequence.lua Tests/Fixtures/Visual/repro docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Add corridor-based directional traffic lights"
```

### Task 8: Rebuild pedestrian crossings per approach instead of all-to-all junction links

This task should remove the neon knot at intersections.

**Files:**
- Modify: `Simulation/PedestrianGraphBuilder.cs`
- Modify: `Simulation/PedestrianPathGenerator.cs`
- Modify: `Tests/GodotStubs.cs`
- Modify: `Tests/NeonTransit.Tests.csproj`
- Add: `Tests/PedestrianGraphBuilderTests.cs`
- Test: `Tests/PedestrianGraphBuilderTests.cs`
- Test: `Tests/Automation/LuaAutomationTests.cs`
- Fixture: `Tests/Fixtures/Visual/hide-buildings.png`

**Step 1: Write the failing test**

Add `Tests/PedestrianGraphBuilderTests.cs` coverage for:

- 4-way node produces 4 crossings, one per approach
- T-junction produces 3 crossings, one per approach
- no all-to-all crossing clique between sidewalk corners

**Step 2: Run test to verify it fails**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~PedestrianGraphBuilderTests" -v m
```

Expected: failure because the current builder connects each unique sidewalk node pair at the junction.

**Step 3: Write minimal implementation**

Refactor crossing generation so it:

- derives crossings from road approaches
- connects only the left/right sidewalk pair across that approach
- renders short, intentional crossing strips instead of a starburst

Do not add pedestrian signal logic in this task.

**Step 4: Run targeted tests and refresh stable-seed fixture if needed**

Use the targeted unit test plus the hide-buildings automation test.

**Step 5: Commit**

```bash
git add Simulation/PedestrianGraphBuilder.cs Simulation/PedestrianPathGenerator.cs Tests/GodotStubs.cs Tests/NeonTransit.Tests.csproj Tests/PedestrianGraphBuilderTests.cs Tests/Automation/LuaAutomationTests.cs Tests/Fixtures/Visual/hide-buildings.png docs/plans/2026-03-06-traffic-and-road-readability.md
git commit -m "Generate one pedestrian crossing per road approach"
```

### Task 9: Enforce minimum spacing on the final planarised intersection set

The early-generation spacing guard is not enough. This task moves the real guarantee to the resolved topology, where it belongs.

**Files:**
- Modify: `Simulation/OrganicRoadTopology.cs`
- Modify: `OrganicRoadGenerator.cs`
- Test: `Tests/OrganicRoadTopologyTests.cs`
- Test: `Tests/Automation/LuaAutomationTests.cs`

**Step 1: Write the failing test**

Extend `Tests/OrganicRoadTopologyTests.cs` with a case where:

- a candidate network survives early generation
- planarisation creates 2 resolved intersections closer than the configured minimum
- the final validator should merge, prune, or reject that outcome

**Step 2: Run test to verify it fails**

```bash
dotnet test Tests/NeonTransit.Tests.csproj --filter "FullyQualifiedName~OrganicRoadTopologyTests" -v m
```

Expected: failure because planarisation currently accepts the clustered resolved nodes.

**Step 3: Write minimal implementation**

Add a final-topology spacing pass after planarisation that:

- identifies resolved intersection nodes
- checks spacing between them
- merges, prunes, or rejects the offending geometry before graph/render generation continues

Keep the cleanup deterministic. Do not invent a broad optimisation pass.

**Step 4: Run targeted tests and stable-seed automation**

Use the targeted topology test plus the hide-buildings and repro screenshot tests.

**Step 5: Commit**

```bash
git add Simulation/OrganicRoadTopology.cs OrganicRoadGenerator.cs Tests/OrganicRoadTopologyTests.cs Tests/Automation/LuaAutomationTests.cs Tests/Fixtures/Visual
git commit -m "Enforce minimum spacing on resolved intersections"
```

### Task 10: Refresh stable-seed fixtures and run full verification

This is the lock-in step. Do not skip it.

**Files:**
- Update: `Tests/Fixtures/Visual/hide-buildings.png`
- Update: `Tests/Fixtures/Visual/repro/camera-frame.png`
- Update: `Tests/Fixtures/Visual/repro/camera-pan.png`
- Update: `Tests/Fixtures/Visual/repro/camera-zoom.png`
- Update: any fixture touched by the directional-light / crossing / road-width changes

**Step 1: Run the repo verification commands**

```bash
dotnet restore NeonTransit.sln
dotnet build NeonTransit.sln
dotnet test Tests/NeonTransit.Tests.csproj -v m
```

**Step 2: Run direct bounded visual checks**

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --seed 123456 \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-repro.lua \
  --debug-autoquit 5
```

```bash
/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' \
  --path . -- \
  --seed 123456 \
  --debug-scene \
  --debug-script-file docs/plans/fixtures/debug-script-hide-buildings.lua \
  --debug-autoquit 5
```

Expected: clean test run and captures that match the refreshed fixture set.

**Step 3: Commit**

```bash
git add Tests/Fixtures/Visual docs/plans/fixtures
git commit -m "Refresh traffic and road readability fixtures"
```
