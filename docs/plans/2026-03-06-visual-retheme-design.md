# Neon Transit Visual Retheme Design

**Goal:** Make the city feel cohesive and readable by replacing the current multi-colour neon look with a tighter cool-night palette, a strong triangulated ground plane, and buildings that no longer block roads and traffic so aggressively.

The quickest way to improve this scene is to retheme the render layer rather than rebuild the generator. The city already has enough structure. The problem is presentation: too many equally loud colours, too little hierarchy, and too much building mass sitting in front of the motion.

The guiding principle is simple: terrain owns structure, roads own circulation, amber owns attention. If an element breaks that hierarchy, it should get toned down rather than compensated for somewhere else.

## Visual Direction

The base palette should sit in deep navy, teal, and cyan. `amber/orange` is the only warm accent, and it needs to stay sparse. Most of the scene should live in the cool family so the eye lands on movement, signals, and a couple of deliberate highlights instead of bouncing between random building colours.

The floor becomes a major part of the composition. The terrain should read as a faceted low-poly surface with clearly visible triangle lines across the full city, not as a flat dark slab with some glow. Those triangle lines need to be strong enough to define the space, but they should still sit behind the roads by staying in the cool palette and avoiding extreme emission.

Buildings should feel like dark smoked-glass masses with restrained cool edge glow. They still need presence, but they shouldn't act like opaque walls. A modest amount of transparency should keep roads and cars legible behind them without turning the skyline into a sorting bug demo.

## Architecture

The generation pipeline stays put. `CityGenerator` still builds terrain, roads, buildings, pedestrian paths, and simulation content in the same order. The retheme lives in how those passes render, not in how the city is laid out.

Most of the work lands in `TerrainGenerator.cs`, `NeonMaterials.cs`, `BuildingGenerator.cs`, `RoadGenerator.cs`, and `scenes/Main.tscn`. A smaller pass updates runtime visuals in `Simulation/Systems/RenderSyncSystem.cs`, `Simulation/TrafficLightRenderer.cs`, and `Simulation/CongestionOverlay.cs` so cars, lights, overlays, and pedestrians belong to the same scene language.

This keeps behavioural risk low. We get a big visual shift without touching schedule logic, pathfinding, traffic rules, or city topology.

## Components And Data Flow

`NeonMaterials.cs` should become the single source of truth for the palette and material tuning. It needs fixed tokens for cool background colours, cool edge colours, the amber highlight, and a few shared emission and opacity levels. Random per-building accent selection should go away or get reduced to a very small landmark-only variation.

`TerrainGenerator.cs` should output two related visuals from the same mesh data: the faceted ground surface and a triangle-line overlay that makes the triangulation obvious at gameplay zoom. The floor is supposed to read as designed geometry, not as a hidden implementation detail.

`BuildingGenerator.cs` should keep the current lot subdivision and massing rules, but swap the current bright block treatment for mostly uniform dark translucent bodies with restrained cool edges. A small number of buildings can pick up amber accents so the skyline still has a couple of anchors.

`RoadGenerator.cs` should keep the current road geometry but retune the material contrast. The road bed should sit clearly on the stronger terrain, and the emissive lines should look intentional rather than like the brightest thing in the city by default.

The runtime renderers should inherit the same palette logic. Cars and traffic signals are the best candidates for amber because they're moving or actionable. Pedestrians, pedestrian paths, and congestion overlays should stay mostly cool so the scene doesn't wander back into rainbow territory.

`scenes/Main.tscn` should also get a pass on environment settings: darker background, cooler fog, and bloom/tonemap values that support glow on dark geometry instead of pumping saturation across the entire frame.

## Risks And Verification

The main rendering risk is transparency. Semi-transparent buildings can sort badly when towers overlap or when overlays and emissive elements stack in front of them. The safer target is partial transparency with solid silhouettes, not full glass boxes.

The second risk is visual competition. A strong triangle floor, glowing roads, cars, traffic lights, and overlays can get noisy quite quickly. The hierarchy above needs to stay intact or this whole exercise just repaints the same problem.

Verification should be half build check, half screenshot check:

- `dotnet restore NeonTransit.sln`
- `dotnet build NeonTransit.sln`
- `/opt/homebrew/bin/timeout 10 '/Applications/Godot_mono.app/Contents/MacOS/Godot' --path . -- --debug-scene --debug-frame-camera --debug-capture .codex-task-logs/visual-retheme.png --debug-autoquit 3`

Success means 3 things:

1. The frame reads as one coherent cool-night palette with amber used deliberately.
2. The triangulated floor is obvious at gameplay zoom.
3. Roads and moving traffic remain readable behind buildings.

## Scope Boundaries

This design does not change simulation behaviour, city topology, or camera controls. It also doesn't depend on custom shaders. If the material-first approach gets most of the way there, that's enough for this pass.
