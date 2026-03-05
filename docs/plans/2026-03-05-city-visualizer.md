# City Visualizer v0.1 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Seed-generated cyberpunk city visualizer with pan/zoom camera, neon-lit box buildings, grid-with-variation roads, and gentle terrain hills.

**Architecture:** A `CityGenerator` orchestrates five sequential passes (terrain → roads → lots → buildings → decoration) from a single `uint` seed. Each pass is a separate C# class. The camera is a fixed-angle isometric rig with WASD pan and scroll zoom. All rendering uses Godot's Forward Plus pipeline with bloom and volumetric fog.

**Tech Stack:** Godot 4.6, C# with Godot.NET.Sdk 4.6.1, .NET 8.0. No external packages.

**Design doc:** `docs/plans/2026-03-05-city-visualizer-design.md`

---

### Task 1: Convert scene from 2D to 3D

The project currently uses a `Node2D` root. Everything in this plan is 3D.

**Files:**
- Modify: `scenes/Main.tscn`
- Modify: `Main.cs`

**Step 1: Update Main.cs to extend Node3D**

Replace the entire file:

```csharp
using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    public override void _Ready()
    {
        GD.Print("Neon Transit booted.");
    }
}
```

**Step 2: Rewrite Main.tscn as a Node3D scene**

Replace the entire file:

```
[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://Main.cs" id="1_main"]

[node name="Main" type="Node3D"]
script = ExtResource("1_main")
```

**Step 3: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path . --headless --quit-after 2`
Expected: exits cleanly, prints "Neon Transit booted."

**Step 4: Commit**

```bash
git add Main.cs scenes/Main.tscn
git commit -m "Convert root scene from Node2D to Node3D"
```

---

### Task 2: Add WorldEnvironment with night sky, bloom, and fog

**Files:**
- Modify: `scenes/Main.tscn`

**Step 1: Add WorldEnvironment to the scene**

Add an Environment resource inline in Main.tscn. After the `[ext_resource]` line, add a sub-resource for the environment, then a WorldEnvironment child node.

The environment should configure:
- **Background:** custom colour, near-black (`Color(0.02, 0.02, 0.05, 1)`)
- **Ambient light:** disabled (source = 0) so emission drives the look
- **Tonemap:** ACES filmic for good bloom response
- **Glow (bloom):** enabled, intensity ~0.8, bloom ~0.3, blend mode additive
- **Volumetric fog:** enabled, density ~0.02, albedo dark blue-grey, emission dark, low ambient light contribution
- **SDFGI / SSAO / SSR:** all off (keep it simple)

The full `.tscn` should look like:

```
[gd_scene load_steps=3 format=3]

[ext_resource type="Script" path="res://Main.cs" id="1_main"]

[sub_resource type="Environment" id="Environment_1"]
background_mode = 1
background_color = Color(0.02, 0.02, 0.05, 1)
ambient_light_source = 0
tonemap_mode = 3
glow_enabled = true
glow_intensity = 0.8
glow_bloom = 0.3
glow_blend_mode = 0
volumetric_fog_enabled = true
volumetric_fog_density = 0.02
volumetric_fog_albedo = Color(0.05, 0.05, 0.1, 1)

[node name="Main" type="Node3D"]
script = ExtResource("1_main")

[node name="WorldEnvironment" type="WorldEnvironment" parent="."]
environment = SubResource("Environment_1")
```

**Step 2: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path . --quit-after 3`
Expected: window opens with a very dark scene (near-black with slight blue). No errors in output.

**Step 3: Commit**

```bash
git add scenes/Main.tscn
git commit -m "Add WorldEnvironment with night sky, bloom, and volumetric fog"
```

---

### Task 3: Add CameraRig with pan and zoom

**Files:**
- Create: `CameraRig.cs`
- Modify: `scenes/Main.tscn`

**Step 1: Create CameraRig.cs**

```csharp
using Godot;

namespace NeonTransit;

/// <summary>
/// Fixed-angle isometric camera with WASD/middle-mouse pan and scroll zoom.
/// Parent this node in the scene; it manages its own Camera3D child.
/// </summary>
public partial class CameraRig : Node3D
{
    [Export] public float PanSpeed = 20.0f;
    [Export] public float ZoomSpeed = 2.0f;
    [Export] public float MinZoom = 10.0f;
    [Export] public float MaxZoom = 80.0f;
    [Export] public float InitialZoom = 40.0f;
    [Export] public float CameraPitch = -45.0f;

    private Camera3D _camera = null!;
    private float _currentZoom;
    private bool _isPanning;

    public override void _Ready()
    {
        _currentZoom = InitialZoom;

        // Create the camera as a child so the scene only needs the CameraRig node.
        _camera = new Camera3D();
        AddChild(_camera);
        _camera.Current = true;

        UpdateCameraTransform();
    }

    public override void _UnhandledInput(InputEvent @event)
    {
        // Scroll zoom
        if (@event is InputEventMouseButton mb)
        {
            if (mb.ButtonIndex == MouseButton.WheelUp)
            {
                _currentZoom = Mathf.Max(MinZoom, _currentZoom - ZoomSpeed);
                UpdateCameraTransform();
                GetViewport().SetInputAsHandled();
            }
            else if (mb.ButtonIndex == MouseButton.WheelDown)
            {
                _currentZoom = Mathf.Min(MaxZoom, _currentZoom + ZoomSpeed);
                UpdateCameraTransform();
                GetViewport().SetInputAsHandled();
            }
            else if (mb.ButtonIndex == MouseButton.Middle)
            {
                _isPanning = mb.Pressed;
            }
        }

        // Middle-mouse drag pan
        if (@event is InputEventMouseMotion mm && _isPanning)
        {
            var pan = new Vector3(-mm.Relative.X, 0, -mm.Relative.Y) * PanSpeed * 0.005f;
            Position += pan;
            GetViewport().SetInputAsHandled();
        }
    }

    public override void _Process(double delta)
    {
        // WASD pan
        var input = Vector3.Zero;
        if (Input.IsKeyPressed(Key.W) || Input.IsKeyPressed(Key.Up))    input.Z -= 1;
        if (Input.IsKeyPressed(Key.S) || Input.IsKeyPressed(Key.Down))  input.Z += 1;
        if (Input.IsKeyPressed(Key.A) || Input.IsKeyPressed(Key.Left))  input.X -= 1;
        if (Input.IsKeyPressed(Key.D) || Input.IsKeyPressed(Key.Right)) input.X += 1;

        if (input != Vector3.Zero)
        {
            input = input.Normalized();
            Position += input * PanSpeed * (float)delta;
        }
    }

    private void UpdateCameraTransform()
    {
        // Position camera at an offset from the pivot, looking down at CameraPitch.
        float pitchRad = Mathf.DegToRad(CameraPitch);
        var offset = new Vector3(0, -Mathf.Sin(pitchRad) * _currentZoom, -Mathf.Cos(pitchRad) * _currentZoom);
        _camera.Position = offset;
        _camera.RotationDegrees = new Vector3(CameraPitch, 0, 0);
    }
}
```

**Step 2: Add CameraRig to the scene**

Add to `Main.tscn` — a `CameraRig` node as a child of Main, with the script attached:

```
[node name="CameraRig" type="Node3D" parent="."]
script = ExtResource("2_camera_rig")
```

And add the ext_resource at the top:

```
[ext_resource type="Script" path="res://CameraRig.cs" id="2_camera_rig"]
```

Update `load_steps` to 4.

**Step 3: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path .`
Expected: dark scene. WASD moves the camera. Scroll wheel zooms in/out. Middle-mouse drag pans. There's nothing to look at yet, but the camera should move smoothly (you can confirm via the debug output or by adding a temporary MeshInstance3D).

**Step 4: Commit**

```bash
git add CameraRig.cs scenes/Main.tscn
git commit -m "Add CameraRig with WASD pan and scroll zoom"
```

---

### Task 4: Create NeonMaterials helper

**Files:**
- Create: `NeonMaterials.cs`

**Step 1: Write NeonMaterials.cs**

This is a static helper that creates `StandardMaterial3D` instances. No Godot node, just a utility class.

```csharp
using Godot;

namespace NeonTransit;

public static class NeonMaterials
{
    // Curated neon palette
    private static readonly Color[] NeonPalette = new[]
    {
        new Color(0.0f, 1.0f, 1.0f),   // cyan
        new Color(1.0f, 0.0f, 0.8f),   // magenta
        new Color(1.0f, 0.2f, 0.6f),   // hot pink
        new Color(0.2f, 0.4f, 1.0f),   // electric blue
        new Color(1.0f, 0.5f, 0.0f),   // orange
        new Color(0.0f, 1.0f, 0.4f),   // green
    };

    /// <summary>Pick a palette colour deterministically from an index.</summary>
    public static Color PaletteColor(int index)
    {
        return NeonPalette[((index % NeonPalette.Length) + NeonPalette.Length) % NeonPalette.Length];
    }

    /// <summary>Dark building body material with faint emissive tint.</summary>
    public static StandardMaterial3D BuildingBody(Color accent)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.03f, 0.03f, 0.06f),
            EmissionEnabled = true,
            Emission = accent * 0.08f,
            EmissionEnergyMultiplier = 1.0f,
        };
    }

    /// <summary>Bright emissive edge/accent material.</summary>
    public static StandardMaterial3D BuildingEdge(Color accent)
    {
        return new StandardMaterial3D
        {
            AlbedoColor = accent,
            EmissionEnabled = true,
            Emission = accent,
            EmissionEnergyMultiplier = 2.5f,
        };
    }

    /// <summary>Dark road surface.</summary>
    public static StandardMaterial3D RoadSurface()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.06f, 0.06f, 0.08f),
        };
    }

    /// <summary>Glowing road centre line.</summary>
    public static StandardMaterial3D RoadCentreLine()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.0f, 0.6f, 1.0f),
            EmissionEnabled = true,
            Emission = new Color(0.0f, 0.6f, 1.0f),
            EmissionEnergyMultiplier = 2.0f,
        };
    }

    /// <summary>Dark terrain surface.</summary>
    public static StandardMaterial3D Terrain()
    {
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(0.02f, 0.02f, 0.04f),
            EmissionEnabled = true,
            Emission = new Color(0.02f, 0.03f, 0.06f),
            EmissionEnergyMultiplier = 0.3f,
        };
    }
}
```

**Step 2: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add NeonMaterials.cs
git commit -m "Add NeonMaterials static helper for emissive materials"
```

---

### Task 5: TerrainGenerator

**Files:**
- Create: `TerrainGenerator.cs`

**Step 1: Write TerrainGenerator.cs**

Generates a subdivided plane mesh with Perlin noise height displacement. Returns a `MeshInstance3D`.

```csharp
using Godot;

namespace NeonTransit;

public static class TerrainGenerator
{
    /// <summary>
    /// Generate a terrain mesh centred at the origin.
    /// </summary>
    /// <param name="size">World-space width/depth of the terrain.</param>
    /// <param name="subdivisions">Vertices per axis (higher = smoother hills).</param>
    /// <param name="heightScale">Maximum hill height.</param>
    /// <param name="seed">Generation seed.</param>
    public static MeshInstance3D Generate(float size, int subdivisions, float heightScale, uint seed)
    {
        var noise = new FastNoiseLite();
        noise.Seed = (int)seed;
        noise.NoiseType = FastNoiseLite.NoiseTypeEnum.Perlin;
        noise.Frequency = 0.01f;
        noise.FractalOctaves = 3;

        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        float step = size / subdivisions;
        float halfSize = size / 2.0f;

        // Generate vertices in a grid, sample noise for Y.
        var heights = new float[subdivisions + 1, subdivisions + 1];
        for (int z = 0; z <= subdivisions; z++)
        {
            for (int x = 0; x <= subdivisions; x++)
            {
                float wx = -halfSize + x * step;
                float wz = -halfSize + z * step;
                heights[x, z] = noise.GetNoise2D(wx, wz) * heightScale;
            }
        }

        // Build triangles.
        for (int z = 0; z < subdivisions; z++)
        {
            for (int x = 0; x < subdivisions; x++)
            {
                float x0 = -halfSize + x * step;
                float x1 = x0 + step;
                float z0 = -halfSize + z * step;
                float z1 = z0 + step;

                var a = new Vector3(x0, heights[x, z], z0);
                var b = new Vector3(x1, heights[x + 1, z], z0);
                var c = new Vector3(x1, heights[x + 1, z + 1], z1);
                var d = new Vector3(x0, heights[x, z + 1], z1);

                // Triangle 1: a-b-c
                st.SetNormal(TriangleNormal(a, b, c));
                st.AddVertex(a);
                st.SetNormal(TriangleNormal(a, b, c));
                st.AddVertex(b);
                st.SetNormal(TriangleNormal(a, b, c));
                st.AddVertex(c);

                // Triangle 2: a-c-d
                st.SetNormal(TriangleNormal(a, c, d));
                st.AddVertex(a);
                st.SetNormal(TriangleNormal(a, c, d));
                st.AddVertex(c);
                st.SetNormal(TriangleNormal(a, c, d));
                st.AddVertex(d);
            }
        }

        st.SetMaterial(NeonMaterials.Terrain());
        var mesh = st.Commit();

        var instance = new MeshInstance3D { Mesh = mesh, Name = "Terrain" };
        return instance;
    }

    /// <summary>Sample terrain height at a world XZ position.</summary>
    public static float SampleHeight(FastNoiseLite noise, float heightScale, float x, float z)
    {
        return noise.GetNoise2D(x, z) * heightScale;
    }

    private static Vector3 TriangleNormal(Vector3 a, Vector3 b, Vector3 c)
    {
        return (b - a).Cross(c - a).Normalized();
    }
}
```

**Step 2: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add TerrainGenerator.cs
git commit -m "Add TerrainGenerator with Perlin noise heightmap"
```

---

### Task 6: RoadGenerator

**Files:**
- Create: `RoadGenerator.cs`

**Step 1: Write RoadGenerator.cs**

Generates a grid road network with variation. Roads are pairs of lane strips (flat quads) projected onto terrain height. Returns a parent `Node3D` containing road meshes.

The generator:
1. Lays out a grid of N×M blocks with randomized spacing
2. Randomly removes some interior road segments for variation
3. Optionally adds 1-2 diagonal boulevards
4. Creates mesh geometry for each road segment as two parallel lane strips

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit;

public static class RoadGenerator
{
    public struct RoadNetwork
    {
        public Node3D RootNode;
        /// <summary>Grid line positions on X axis (vertical roads).</summary>
        public float[] XLines;
        /// <summary>Grid line positions on Z axis (horizontal roads).</summary>
        public float[] ZLines;
        /// <summary>Set of active horizontal segments: (row, colStart, colEnd).</summary>
        public HashSet<(int row, int col)> HorizontalSegments;
        /// <summary>Set of active vertical segments: (col, rowStart, rowEnd).</summary>
        public HashSet<(int col, int row)> VerticalSegments;
    }

    /// <param name="citySize">Total city width/depth.</param>
    /// <param name="gridLines">Number of road lines per axis (including boundary).</param>
    /// <param name="seed">Generation seed.</param>
    /// <param name="noise">Shared noise instance for terrain height sampling.</param>
    /// <param name="heightScale">Terrain height scale for projecting roads onto terrain.</param>
    public static RoadNetwork Generate(float citySize, int gridLines, uint seed, FastNoiseLite noise, float heightScale)
    {
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xR0AD; // offset so roads differ from terrain

        float halfSize = citySize / 2.0f;
        float laneWidth = 0.8f;
        float laneGap = 0.15f;     // gap between the two lane strips
        float roadElevation = 0.1f; // slight offset above terrain to avoid z-fighting

        // Generate grid line positions with randomized spacing.
        float[] xLines = GenerateGridLines(rng, gridLines, halfSize);
        float[] zLines = GenerateGridLines(rng, gridLines, halfSize);

        // Start with all segments active.
        var hSegments = new HashSet<(int row, int col)>();
        var vSegments = new HashSet<(int col, int row)>();

        for (int row = 0; row < zLines.Length; row++)
            for (int col = 0; col < xLines.Length - 1; col++)
                hSegments.Add((row, col));

        for (int col = 0; col < xLines.Length; col++)
            for (int row = 0; row < zLines.Length - 1; row++)
                vSegments.Add((col, row));

        // Remove ~20% of interior segments for variation.
        // Never remove boundary segments (first/last row/col).
        RemoveInteriorSegments(rng, hSegments, vSegments, xLines.Length, zLines.Length, 0.20f);

        // Build meshes.
        var root = new Node3D { Name = "Roads" };

        var surfaceMat = NeonMaterials.RoadSurface();
        var lineMat = NeonMaterials.RoadCentreLine();

        // Horizontal segments
        foreach (var (row, col) in hSegments)
        {
            float z = zLines[row];
            float x0 = xLines[col];
            float x1 = xLines[col + 1];
            AddRoadSegment(root, new Vector3(x0, 0, z), new Vector3(x1, 0, z),
                laneWidth, laneGap, roadElevation, noise, heightScale, surfaceMat, lineMat);
        }

        // Vertical segments
        foreach (var (col, row) in vSegments)
        {
            float x = xLines[col];
            float z0 = zLines[row];
            float z1 = zLines[row + 1];
            AddRoadSegment(root, new Vector3(x, 0, z0), new Vector3(x, 0, z1),
                laneWidth, laneGap, roadElevation, noise, heightScale, surfaceMat, lineMat);
        }

        return new RoadNetwork
        {
            RootNode = root,
            XLines = xLines,
            ZLines = zLines,
            HorizontalSegments = hSegments,
            VerticalSegments = vSegments,
        };
    }

    private static float[] GenerateGridLines(RandomNumberGenerator rng, int count, float halfSize)
    {
        var lines = new float[count];
        lines[0] = -halfSize;
        lines[count - 1] = halfSize;

        // Distribute interior lines with jitter.
        float baseSpacing = (halfSize * 2.0f) / (count - 1);
        for (int i = 1; i < count - 1; i++)
        {
            float nominal = -halfSize + i * baseSpacing;
            float jitter = rng.RandfRange(-baseSpacing * 0.25f, baseSpacing * 0.25f);
            lines[i] = nominal + jitter;
        }

        return lines;
    }

    private static void RemoveInteriorSegments(
        RandomNumberGenerator rng,
        HashSet<(int, int)> hSegs,
        HashSet<(int, int)> vSegs,
        int xCount, int zCount,
        float removeChance)
    {
        // Horizontal: skip first and last row.
        var hToRemove = new List<(int, int)>();
        foreach (var seg in hSegs)
        {
            if (seg.Item1 == 0 || seg.Item1 == zCount - 1) continue;
            if (rng.Randf() < removeChance) hToRemove.Add(seg);
        }
        foreach (var seg in hToRemove) hSegs.Remove(seg);

        // Vertical: skip first and last col.
        var vToRemove = new List<(int, int)>();
        foreach (var seg in vSegs)
        {
            if (seg.Item1 == 0 || seg.Item1 == xCount - 1) continue;
            if (rng.Randf() < removeChance) vToRemove.Add(seg);
        }
        foreach (var seg in vToRemove) vSegs.Remove(seg);
    }

    private static void AddRoadSegment(
        Node3D parent, Vector3 start, Vector3 end,
        float laneWidth, float laneGap, float elevation,
        FastNoiseLite noise, float heightScale,
        StandardMaterial3D surfaceMat, StandardMaterial3D lineMat)
    {
        var dir = (end - start).Normalized();
        var perp = new Vector3(-dir.Z, 0, dir.X); // perpendicular on XZ plane

        float totalWidth = laneWidth * 2 + laneGap;

        // Sample terrain heights at endpoints.
        float h0 = TerrainGenerator.SampleHeight(noise, heightScale, start.X, start.Z) + elevation;
        float h1 = TerrainGenerator.SampleHeight(noise, heightScale, end.X, end.Z) + elevation;

        // Lane 1 (left of centre)
        float offset1 = -(laneWidth / 2.0f + laneGap / 2.0f);
        AddLaneQuad(parent, start, end, dir, perp, offset1, laneWidth, h0, h1, surfaceMat);

        // Lane 2 (right of centre)
        float offset2 = laneWidth / 2.0f + laneGap / 2.0f;
        AddLaneQuad(parent, start, end, dir, perp, offset2, laneWidth, h0, h1, surfaceMat);

        // Centre line (thin emissive strip)
        AddLaneQuad(parent, start, end, dir, perp, 0, laneGap * 0.5f, h0, h1, lineMat);
    }

    private static void AddLaneQuad(
        Node3D parent, Vector3 start, Vector3 end,
        Vector3 dir, Vector3 perp,
        float lateralOffset, float width, float h0, float h1,
        StandardMaterial3D mat)
    {
        var st = new SurfaceTool();
        st.Begin(Mesh.PrimitiveType.Triangles);

        Vector3 centre0 = new Vector3(start.X, h0, start.Z) + perp * lateralOffset;
        Vector3 centre1 = new Vector3(end.X, h1, end.Z) + perp * lateralOffset;
        Vector3 side = perp * (width / 2.0f);

        var a = centre0 - side;
        var b = centre0 + side;
        var c = centre1 + side;
        var d = centre1 - side;

        var normal = Vector3.Up;
        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(b);
        st.SetNormal(normal);
        st.AddVertex(c);

        st.SetNormal(normal);
        st.AddVertex(a);
        st.SetNormal(normal);
        st.AddVertex(c);
        st.SetNormal(normal);
        st.AddVertex(d);

        st.SetMaterial(mat);
        var mesh = st.Commit();
        parent.AddChild(new MeshInstance3D { Mesh = mesh });
    }
}
```

**Note:** The `0xR0AD` seed offset is a placeholder — use a literal like `0x523F` or any constant. The implementing agent should pick a real hex value. The intent is just to decorrelate road randomness from terrain noise.

**Step 2: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add RoadGenerator.cs
git commit -m "Add RoadGenerator with grid layout and variation"
```

---

### Task 7: BuildingGenerator

**Files:**
- Create: `BuildingGenerator.cs`

**Step 1: Write BuildingGenerator.cs**

Subdivides blocks into lots and places box buildings. Uses the road network's grid lines to identify blocks, then fills each block with one or more buildings.

```csharp
using Godot;
using System.Collections.Generic;

namespace NeonTransit;

public static class BuildingGenerator
{
    /// <param name="roads">The road network (for grid lines and active segments).</param>
    /// <param name="citySize">City width/depth.</param>
    /// <param name="seed">Generation seed.</param>
    /// <param name="noise">Shared noise for terrain height.</param>
    /// <param name="heightScale">Terrain height scale.</param>
    public static Node3D Generate(RoadGenerator.RoadNetwork roads, float citySize, uint seed,
        FastNoiseLite noise, float heightScale)
    {
        var root = new Node3D { Name = "Buildings" };
        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ 0xBLD1;

        float[] xLines = roads.XLines;
        float[] zLines = roads.ZLines;
        float cityCentreX = 0;
        float cityCentreZ = 0;
        float maxDist = citySize * 0.6f; // for height falloff

        int buildingIndex = 0;

        // Iterate over each block (space between adjacent grid lines).
        for (int bz = 0; bz < zLines.Length - 1; bz++)
        {
            for (int bx = 0; bx < xLines.Length - 1; bx++)
            {
                float x0 = xLines[bx];
                float x1 = xLines[bx + 1];
                float z0 = zLines[bz];
                float z1 = zLines[bz + 1];

                float blockW = x1 - x0;
                float blockD = z1 - z0;

                // Skip blocks that are too small.
                if (blockW < 3.0f || blockD < 3.0f) continue;

                float margin = 1.0f; // setback from road

                // Subdivide into lots.
                var lots = SubdivideBlock(rng, x0 + margin, z0 + margin,
                    blockW - margin * 2, blockD - margin * 2);

                foreach (var lot in lots)
                {
                    float cx = lot.X + lot.Width / 2.0f;
                    float cz = lot.Z + lot.Depth / 2.0f;

                    // Height driven by distance from centre + noise.
                    float dist = Mathf.Sqrt((cx - cityCentreX) * (cx - cityCentreX) +
                                            (cz - cityCentreZ) * (cz - cityCentreZ));
                    float distFactor = Mathf.Clamp(1.0f - dist / maxDist, 0.1f, 1.0f);
                    float baseHeight = rng.RandfRange(3.0f, 8.0f) + distFactor * rng.RandfRange(5.0f, 25.0f);

                    float terrainY = TerrainGenerator.SampleHeight(noise, heightScale, cx, cz);

                    Color accent = NeonMaterials.PaletteColor(buildingIndex);
                    var building = CreateBuilding(lot.Width * 0.9f, lot.Depth * 0.9f, baseHeight,
                        terrainY, accent, baseHeight > 15.0f);

                    building.Position = new Vector3(cx, terrainY, cz);
                    root.AddChild(building);
                    buildingIndex++;
                }
            }
        }

        return root;
    }

    private struct Lot
    {
        public float X, Z, Width, Depth;
    }

    private static List<Lot> SubdivideBlock(RandomNumberGenerator rng, float x, float z, float w, float d)
    {
        var lots = new List<Lot>();

        // Decide how many subdivisions (1-3 per axis based on block size).
        int xDivs = w > 12.0f ? rng.RandiRange(2, 3) : (w > 6.0f ? rng.RandiRange(1, 2) : 1);
        int zDivs = d > 12.0f ? rng.RandiRange(2, 3) : (d > 6.0f ? rng.RandiRange(1, 2) : 1);

        float lotW = w / xDivs;
        float lotD = d / zDivs;

        for (int iz = 0; iz < zDivs; iz++)
        {
            for (int ix = 0; ix < xDivs; ix++)
            {
                lots.Add(new Lot
                {
                    X = x + ix * lotW,
                    Z = z + iz * lotD,
                    Width = lotW,
                    Depth = lotD,
                });
            }
        }

        return lots;
    }

    private static Node3D CreateBuilding(float width, float depth, float height,
        float terrainY, Color accent, bool hasSetback)
    {
        var building = new Node3D();

        float baseHeight = hasSetback ? height * 0.65f : height;
        float setbackHeight = height - baseHeight;
        float setbackInset = 0.3f; // how much narrower the setback portion is per side

        // Base box
        var baseMesh = CreateBox(width, baseHeight, depth);
        var baseInst = new MeshInstance3D
        {
            Mesh = baseMesh,
            MaterialOverride = NeonMaterials.BuildingBody(accent),
            Position = new Vector3(0, baseHeight / 2.0f, 0),
        };
        building.AddChild(baseInst);

        // Edge wireframe overlay for neon glow — use a slightly larger box with wireframe.
        var edgeMesh = CreateBox(width + 0.05f, baseHeight + 0.05f, depth + 0.05f);
        var edgeInst = new MeshInstance3D
        {
            Mesh = edgeMesh,
            MaterialOverride = CreateWireframeMaterial(accent),
            Position = new Vector3(0, baseHeight / 2.0f, 0),
        };
        building.AddChild(edgeInst);

        // Setback portion
        if (hasSetback && setbackHeight > 1.0f)
        {
            float sw = width - setbackInset * 2;
            float sd = depth - setbackInset * 2;
            if (sw > 0.5f && sd > 0.5f)
            {
                Color setbackAccent = NeonMaterials.PaletteColor(
                    (int)(accent.R * 1000) + 1); // different accent
                var setbackMesh = CreateBox(sw, setbackHeight, sd);
                var setbackInst = new MeshInstance3D
                {
                    Mesh = setbackMesh,
                    MaterialOverride = NeonMaterials.BuildingBody(setbackAccent),
                    Position = new Vector3(0, baseHeight + setbackHeight / 2.0f, 0),
                };
                building.AddChild(setbackInst);

                var setbackEdge = CreateBox(sw + 0.05f, setbackHeight + 0.05f, sd + 0.05f);
                var setbackEdgeInst = new MeshInstance3D
                {
                    Mesh = setbackEdge,
                    MaterialOverride = CreateWireframeMaterial(setbackAccent),
                    Position = new Vector3(0, baseHeight + setbackHeight / 2.0f, 0),
                };
                building.AddChild(setbackEdgeInst);
            }
        }

        return building;
    }

    private static BoxMesh CreateBox(float width, float height, float depth)
    {
        return new BoxMesh
        {
            Size = new Vector3(width, height, depth),
        };
    }

    private static StandardMaterial3D CreateWireframeMaterial(Color accent)
    {
        // Wireframe rendering: use a transparent material that only renders edges.
        // In Godot, we can approximate this with a semi-transparent emissive material
        // on a slightly-oversized mesh — not true wireframe, but reads as glowing edges
        // from a distance with bloom.
        return new StandardMaterial3D
        {
            AlbedoColor = new Color(accent.R, accent.G, accent.B, 0.15f),
            EmissionEnabled = true,
            Emission = accent,
            EmissionEnergyMultiplier = 2.0f,
            Transparency = BaseMaterial3D.TransparencyEnum.Alpha,
            ShadingMode = BaseMaterial3D.ShadingModeEnum.Unshaded,
        };
    }
}
```

**Step 2: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

**Step 3: Commit**

```bash
git add BuildingGenerator.cs
git commit -m "Add BuildingGenerator with lot subdivision and neon box buildings"
```

---

### Task 8: CityGenerator orchestrator

**Files:**
- Create: `CityGenerator.cs`
- Modify: `Main.cs`

**Step 1: Write CityGenerator.cs**

Orchestrates the 5-pass pipeline. Takes a seed, runs terrain → roads → buildings, adds everything as children.

```csharp
using Godot;

namespace NeonTransit;

public partial class CityGenerator : Node3D
{
    [Export] public float CitySize = 120.0f;
    [Export] public int GridLines = 10;
    [Export] public int TerrainSubdivisions = 64;
    [Export] public float TerrainHeightScale = 3.0f;

    public void Generate(uint seed)
    {
        // Clear previous city.
        foreach (var child in GetChildren())
        {
            child.QueueFree();
        }

        // Shared noise for terrain height sampling across all passes.
        var noise = new FastNoiseLite();
        noise.Seed = (int)seed;
        noise.NoiseType = FastNoiseLite.NoiseTypeEnum.Perlin;
        noise.Frequency = 0.01f;
        noise.FractalOctaves = 3;

        // Pass 1: Terrain
        var terrain = TerrainGenerator.Generate(CitySize, TerrainSubdivisions, TerrainHeightScale, seed);
        AddChild(terrain);

        // Pass 2: Roads
        var roads = RoadGenerator.Generate(CitySize, GridLines, seed, noise, TerrainHeightScale);
        AddChild(roads.RootNode);

        // Pass 3-4: Buildings (lot subdivision + placement)
        var buildings = BuildingGenerator.Generate(roads, CitySize, seed, noise, TerrainHeightScale);
        AddChild(buildings);

        GD.Print($"City generated with seed {seed}: terrain + roads + buildings.");
    }
}
```

**Step 2: Update Main.cs to create and wire up CityGenerator**

```csharp
using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    private CityGenerator _cityGenerator = null!;

    public override void _Ready()
    {
        _cityGenerator = new CityGenerator { Name = "CityGenerator" };
        AddChild(_cityGenerator);

        // Check for --seed CLI argument.
        var args = OS.GetCmdlineUserArgs();
        uint seed = GD.Randi();

        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--seed" && uint.TryParse(args[i + 1], out uint parsedSeed))
            {
                seed = parsedSeed;
                break;
            }
        }

        _cityGenerator.Generate(seed);
    }

    public void RegenerateCity()
    {
        _cityGenerator.Generate(GD.Randi());
    }
}
```

**Step 3: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path .`
Expected: window opens showing a dark cityscape with neon-lit buildings and road grid on gentle terrain. Camera can pan/zoom.

Run: `godot --path . -- --seed 42`
Expected: same city every time seed 42 is used.

**Step 4: Commit**

```bash
git add CityGenerator.cs Main.cs
git commit -m "Add CityGenerator orchestrator and wire into Main"
```

---

### Task 9: Add UI with Generate button and seed display

**Files:**
- Create: `CityUI.cs`
- Modify: `scenes/Main.tscn`
- Modify: `Main.cs`

**Step 1: Write CityUI.cs**

A `CanvasLayer` with a Generate button and seed label, styled with neon colours.

```csharp
using Godot;

namespace NeonTransit;

public partial class CityUI : CanvasLayer
{
    private Button _generateButton = null!;
    private Label _seedLabel = null!;

    [Signal]
    public delegate void GenerateRequestedEventHandler();

    public override void _Ready()
    {
        // Container at bottom-centre.
        var container = new VBoxContainer();
        container.AnchorsPreset = (int)Control.LayoutPreset.CenterBottom;
        container.GrowHorizontal = Control.GrowDirection.Both;
        container.GrowVertical = Control.GrowDirection.Begin;
        container.OffsetBottom = -20;
        container.OffsetTop = -80;
        container.OffsetLeft = -100;
        container.OffsetRight = 100;

        _seedLabel = new Label
        {
            HorizontalAlignment = HorizontalAlignment.Center,
            Text = "",
        };
        _seedLabel.AddThemeColorOverride("font_color", new Color(0.0f, 0.8f, 1.0f, 0.6f));
        _seedLabel.AddThemeFontSizeOverride("font_size", 12);
        container.AddChild(_seedLabel);

        _generateButton = new Button { Text = "Generate City" };
        _generateButton.AddThemeColorOverride("font_color", new Color(0.0f, 1.0f, 1.0f));
        _generateButton.Pressed += OnGeneratePressed;
        container.AddChild(_generateButton);

        AddChild(container);
    }

    public void ShowSeed(uint seed)
    {
        _seedLabel.Text = $"seed: {seed}";
    }

    public void SetGenerating(bool generating)
    {
        _generateButton.Disabled = generating;
        _generateButton.Text = generating ? "Generating..." : "Generate City";
    }

    private void OnGeneratePressed()
    {
        EmitSignal(SignalName.GenerateRequested);
    }
}
```

**Step 2: Update Main.cs to include UI**

Update Main.cs so it creates the UI, connects the signal, and shows the seed:

```csharp
using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    private CityGenerator _cityGenerator = null!;
    private CityUI _ui = null!;
    private uint _currentSeed;

    public override void _Ready()
    {
        // Camera rig is added via the scene file.

        _cityGenerator = new CityGenerator { Name = "CityGenerator" };
        AddChild(_cityGenerator);

        _ui = new CityUI { Name = "UI" };
        _ui.GenerateRequested += OnGenerateRequested;
        AddChild(_ui);

        // Check for --seed CLI argument.
        var args = OS.GetCmdlineUserArgs();
        _currentSeed = GD.Randi();

        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--seed" && uint.TryParse(args[i + 1], out uint parsedSeed))
            {
                _currentSeed = parsedSeed;
                break;
            }
        }

        GenerateCity(_currentSeed);
    }

    private void OnGenerateRequested()
    {
        GenerateCity(GD.Randi());
    }

    private void GenerateCity(uint seed)
    {
        _currentSeed = seed;
        _ui.SetGenerating(true);
        _cityGenerator.Generate(seed);
        _ui.ShowSeed(seed);
        _ui.SetGenerating(false);
    }
}
```

**Step 3: Verify**

Run: `dotnet build NeonTransit.sln`
Expected: build succeeds.

Run: `godot --path .`
Expected: city generates on launch with "Generate City" button visible at bottom-centre, seed number shown. Clicking the button generates a new city.

**Step 4: Commit**

```bash
git add CityUI.cs Main.cs scenes/Main.tscn
git commit -m "Add UI with Generate City button and seed display"
```

---

### Task 10: Final integration test and polish

**Files:**
- Possibly modify: any file that has issues from integration

**Step 1: Full build verification**

Run: `dotnet build NeonTransit.sln`
Expected: clean build, zero warnings.

**Step 2: Run with random seed**

Run: `godot --path .`
Expected:
- Dark cityscape renders immediately on launch
- Buildings have neon-glowing edges with varied colours
- Roads are visible as paired lane strips with glowing centre lines
- Terrain has gentle hills (buildings/roads follow elevation)
- Bloom makes neon edges glow and bleed
- Volumetric fog sits between buildings
- WASD pans, scroll zooms
- Generate button at bottom generates a new city

**Step 3: Run with fixed seed twice**

Run: `godot --path . -- --seed 12345`
Then close and run again with the same seed.
Expected: identical city both times.

**Step 4: Fix any issues found during integration**

If any visual or functional issues are found, fix them and re-verify.

**Step 5: Commit**

```bash
git add -A
git commit -m "v0.1: seed-generated cyberpunk city visualizer"
```
