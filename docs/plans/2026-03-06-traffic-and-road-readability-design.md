# Traffic And Road Readability Design

**Goal:** Make the current road classes legible, tighten vehicle behaviour so traffic looks believable, and replace the single-light-per-intersection model with a simple directional signal system that doesn't turn into a full traffic simulator.

The core problem is that the current traffic rules and the current road visuals don't really agree. Medium roads allow behaviour that the player can't read from the scene, cars sit too close to each other, and intersections are controlled by a single coarse light state that makes everything feel a bit toy-like. The fix is to make road class, lane layout, vehicle behaviour, and signal control come from the same small set of rules.

This pass keeps the current effective road taxonomy. We are still working with what pretty much reads as `small` and `medium` roads today. The design does need to leave room for bigger future roads, though, so the choices here should scale into an `avenue` later without getting thrown away.

## Visual Direction

The immediate visual job is to make `small` and `medium` roads look different enough that the traffic rules make sense on sight. If overtaking is only allowed on medium roads, that needs to be obvious from the frame without the player memorising implementation details.

`Small` roads stay close to what they are now, but more intentionally so:

- 1 lane per direction
- narrower overall road width
- a single centre divider mark
- no extra painted lane structure that implies passing room

`Medium` roads should read as proper multi-lane corridors:

- 2 lanes per direction
- noticeably wider pavement than small roads
- dashed lane dividers inside each direction
- a stronger painted separator between opposing directions
- lane spacing wide enough that opposite-direction traffic no longer looks like it is brushing mirrors

The centre separation stays painted for now. That is deliberate. A physical median would be the next step up in hierarchy, and it is more useful to keep that in reserve for a future `avenue` than to half-spend it on medium roads.

## Future Road Hierarchy

We are not implementing more road classes in this pass, but the current design should point in the right direction. The likely future family is:

- `Small`: 1 lane each way, local movement
- `Medium`: 2 lanes each way, basic overtaking and corridor traffic
- `Avenue`: 2 lanes each way plus a real middle corridor for transit, planting, or a reserved lane family

That matters because the visual language should stack cleanly. `Small` is one simple ribbon. `Medium` is a wider ribbon with clear multi-lane markings. `Avenue` can then become the first type with real spatial separation in the middle, whether that is a tram corridor, bus corridor, or a planted reservation.

## Traffic Behaviour

The traffic model should get a bit more structured, but not massively more complicated. The main rule is that manoeuvres come from road class, not from ad-hoc exceptions.

`Small` roads:

- no overtaking
- lower default cruising speed
- stronger reliance on following-gap behaviour because there is no passing option

`Medium` roads:

- overtaking allowed only on same-direction multi-lane carriageways
- overtaking only into an adjacent lane travelling the same way
- cars should return to the travel lane after a pass when it is safe
- no overtaking if the merge-back would be unsafe before a conflict area or a slower cluster

This means a car cannot use the passing lane as its permanent home lane just because it got there once. The lane model should act more like "travel lane plus temporary passing lane" than "pick a lane at random and stay there forever."

## Following Distance And Speed Control

Cars need more than a fixed "if close, brake" rule. They should maintain a proper standstill gap plus a speed-based time gap, otherwise traffic always collapses into touching capsules the moment speed varies.

The recommended model is:

- a minimum standstill gap so stopped cars never overlap visually
- a time-gap target so faster cars leave more space
- target speed reduced smoothly as the lead-car gap closes

This solves a couple of things at once. It stops bumper-touching in queues, makes braking less twitchy, and gives overtaking logic some actual room to make decisions instead of reacting at the last second.

## Acceleration And Per-Car Variation

Acceleration already exists, but it is too uniform and a bit too abrupt. Cars should feel like they have inertia, even in this stylised simulation.

The updated model should keep the current acceleration / braking structure but tune it toward:

- slightly lower default acceleration
- smoother recovery after stopping or slowing
- less binary speed changes around lights and congestion

Each car should also get a small amount of variation in:

- preferred cruising speed
- acceleration
- comfortable following gap

The spread wants to stay subtle. The goal is to avoid cloned traffic, not to create aggressive personalities or a mini driving game.

## Intersection Slowdown

Cars should not slow at every graph node. That makes local movement feel artificial quite quickly. They only need approach caution when the upcoming node actually represents a controlled or conflicting movement.

The rule is:

- slow on approach if the upcoming intersection has traffic lights
- slow on approach if the upcoming intersection has cross traffic that can conflict with the current movement
- do not slow at uncontested or trivial nodes by default

This keeps neighbourhood streets flowing while still making contested junctions feel like spaces where drivers are paying attention.

## Traffic Lights

The current "one light for the whole intersection" model is too coarse. It looks wrong and it also makes behaviour harder to reason about. At the same time, a full traffic-signal simulation would be a lot of machinery for not much gain in this project.

The right middle ground is directional lights with corridor-based phases.

Signal control should work like this:

- each intersection has signal groups by incoming direction, not one global state
- non-conflicting directions can be green together
- grouping is automatic by corridor rather than by an explicit conflict graph

For a normal 4-way:

- north/south corridor green together
- east/west corridor green together
- optional short all-red between phase switches

For a T-junction:

- the through corridor gets one phase
- the side approach gets one phase

Cars only need to know whether their incoming movement is currently allowed. We are explicitly not doing lane-level arrows, protected turn stages, or full turn-conflict modelling in this pass.

## Junction Geometry And Vehicle Paths

There is a related issue sitting nearby: when road corners meet, the visual join is harsh, and vehicles follow equally harsh segment-to-segment paths. That deserves its own implementation focus, but it should be acknowledged here because it interacts with the traffic work.

The intended long-term direction is:

- visually smoother corner geometry at junctions
- vehicles following the improved path rather than snapping through straight graph edges

That does not need to block the traffic readability pass, but it does need to stay compatible with it. Any later curve smoothing should preserve the same road-class rules, lane spacing, and signal checks described above.

## Architecture Impact

Most of this lands in a fairly small part of the codebase, which is good news.

Main behaviour changes:

- `OrganicRoadGenerator.cs` for visual cross-section differences between small and medium roads
- `RoadGraphBuilder.cs` for lane counts and road metadata reflected into the graph
- `TrafficSystem.cs` for following distance, overtaking rules, merge-back behaviour, speed control, and intersection approach logic
- `TrafficLightController.cs` plus `TrafficLightRenderer.cs` for directional corridor-based phases and visuals

Data model changes should stay modest. We likely need a little more per-car state and a little more per-edge or per-node road metadata, but not a new simulation architecture.

## Risks

The main risk is behavioural incoherence. If road visuals say one thing and the traffic rules say another, the whole pass gets harder to read instead of easier. Road width, lane spacing, lane markings, and overtaking rules need to stay aligned.

The second risk is traffic deadlock or lane weirdness. Once cars can pass and merge back with more explicit rules, it is easy to get cars that hover in the passing lane, oscillate, or never find a valid return. The design wants conservative merge logic rather than clever merge logic.

The third risk is over-simulating intersections. A directional-light system that drifts into full conflict resolution, turn permissions, or starvation handling will get expensive in code quite quickly. Corridor-based phases are the guard rail here.

## Verification

Verification needs to cover both behaviour and readability. This is not one of those cases where a green unit test suite tells the whole story.

- `dotnet restore NeonTransit.sln`
- `dotnet build NeonTransit.sln`
- `dotnet test Tests/NeonTransit.Tests.csproj`
- run the bounded Godot debug scene captures for stable-seed visual checks

Success means:

1. Small and medium roads are visually distinct without labels.
2. Opposing traffic on medium roads no longer appears to graze past.
3. Cars maintain visible following gaps in queues and while moving.
4. Overtaking only happens on medium roads and only into same-direction lanes.
5. Cars merge back after passing when safe.
6. Cars do not treat every node as a caution zone.
7. Intersections with lights or cross traffic read as controlled spaces.
8. Traffic lights visibly control directions, not the whole junction as one blob.

## Scope Boundaries

This pass does not introduce a full new road taxonomy, lane-level turn arrows, bus lanes, tram corridors, or a proper traffic-engineering simulator. It also does not require the junction-curve work to land immediately, though the design leaves room for that to happen next.

The aim here is narrower and more useful: make the current roads readable, make the current traffic believable, and stop the system from looking like the cars and the road geometry were designed by different people on different days.
