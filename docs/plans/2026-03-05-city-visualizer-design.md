# Neon Transit v0.1 — City Visualizer Design

**Goal:** Seed-generated cyberpunk city that the player can pan and zoom around. No transit, no gameplay, no vehicles, no player building. Just roads, buildings, terrain, and neon atmosphere.

## City Generation Pipeline

All generation is deterministic from a single `uint` seed. Same seed, same city.

Five sequential passes:

1. **Terrain** — Layered Perlin noise heightmap. Gentle hills, nothing dramatic. Rendered as a subdivided plane `MeshInstance3D` with vertex displacement.

2. **Road network** — Coarse grid (~16×16 blocks) on the XZ plane. Main arterials span the full city width/height. A variation pass randomizes block sizes, removes some interior segments, and inserts 1-2 diagonal boulevards. All roads are self-contained — nothing leaves the city boundary. Roads are pairs of thin flat quads (two lane strips) projected onto terrain height.

3. **Lot subdivision** — Each block enclosed by roads is subdivided into rectangular building lots. Lot count and size vary by seed.

4. **Building placement** — Each lot gets a box building. Height is driven by distance from city centre (taller near centre) plus noise. Width/depth fill most of the lot with a small margin. Taller buildings get one setback — the top portion is narrower than the base.

5. **Decoration pass** _(stretch goal)_ — Occasional empty lots or parks (flat emissive quads) to break monotony.

Scale target: ~100-200 buildings with a proper road network. Big enough to feel like a real place, small enough to keep generation fast.

## Visual Style

The look comes from materials and post-processing, not geometry.

**Buildings:**
- Dark base material (near-black, slight blue tint)
- Glowing neon edges via emission — each building gets a random accent from a curated neon palette (cyan, magenta, hot pink, electric blue, orange, green)
- Setback portions use a different/brighter accent than the base
- No textures — colour and emission only

**Roads:**
- Two parallel flat strips per road (lane pairs), dark grey
- Thin neon emissive centre line
- Intersections are overlapping road strips, no special geometry

**Terrain:**
- Very dark surface (charcoal/deep navy)
- Subtle grid-line pattern or faint emissive texture
- Not prominent — background for buildings and roads

**Lighting & atmosphere:**
- Always night, no directional sun
- Very low ambient light — emission drives the look
- Bloom post-processing for neon glow bleed
- Volumetric fog/haze sitting between buildings at low elevation
- Dark gradient sky, no stars — fog obscures the horizon

## Camera & Controls

Fixed-angle isometric-style perspective camera (~45° pitch). No rotation, no orbit, no tilt.

- **Pan:** WASD keys or middle-mouse drag, moves on XZ plane
- **Zoom:** Scroll wheel, clamped to min/max bounds
- **Terrain following:** Camera pivot loosely tracks terrain height

Implementation: `Camera3D` parented to a pivot `Node3D`. Pan moves the pivot. Zoom adjusts camera distance along its forward axis.

## Scene Architecture

```
Main (Node3D)
├── WorldEnvironment
├── CameraRig (Node3D)
│   └── Camera3D
├── CityGenerator (Node3D)
│   ├── Terrain (MeshInstance3D)
│   ├── Roads (Node3D)
│   └── Buildings (Node3D)
└── UI (CanvasLayer)
    └── GenerateButton (Button)
```

**C# classes:**
- `CameraRig.cs` — pan, zoom, clamping
- `CityGenerator.cs` — orchestrates the 5-pass pipeline from a seed
- `TerrainGenerator.cs` — Perlin noise heightmap → mesh
- `RoadGenerator.cs` — grid layout + variation → road meshes
- `BuildingGenerator.cs` — lot subdivision + box placement → building meshes
- `NeonMaterials.cs` — static helper for emissive materials from the neon palette

No ECS, no signals between systems, no event bus. One-shot generator with a viewer. Sub-generators return meshes, `CityGenerator` parents them.

## UI & Seed Flow

- **"Generate City" button** at bottom-centre, neon-styled (dark bg, neon border/text)
- Clicking picks a random `uint` seed, passes to `CityGenerator`
- Current seed displayed as small text near the button (for noting/sharing)
- Button shows "Generating..." and disables while working
- On first launch, auto-generate a city immediately
- **CLI option:** `--seed <value>` generates that specific city on launch, no button prompt. For testing and reproducibility.

## Scope boundaries

Explicitly **not** in v0.1:
- Vehicles, transit routes, or any moving entities
- Player building or city modification
- Economy, citizens, simulation
- Day/night cycle
- Manual seed text entry
- Camera rotation
- ECS (deferred to when entities with behaviour arrive)
