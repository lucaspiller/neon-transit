using Godot;
using NeonTransit.Simulation;
using System.IO;

namespace NeonTransit;

public partial class Main : Node3D
{
    private CityGenerator _cityGenerator = null!;
    private CityUI _ui = null!;
    private SimulationManager? _simulationManager;
    private DebugAutomationHost? _debugAutomationHost;
    private SceneDebugOptions _sceneDebugOptions;
    private uint _currentSeed;
    private double _debugElapsedSeconds;

    public override void _Ready()
    {
        // Camera rig is added via the scene file.

        _cityGenerator = new CityGenerator { Name = "CityGenerator" };
        AddChild(_cityGenerator);

        _ui = new CityUI { Name = "UI" };
        _ui.GenerateRequested += OnGenerateRequested;
        _ui.PauseToggled += OnPauseToggled;
        _ui.TimeScaleRequested += OnTimeScaleRequested;
        _ui.CongestionToggled += OnCongestionToggled;
        AddChild(_ui);

        // Check for --seed CLI argument.
        var args = OS.GetCmdlineUserArgs();
        _sceneDebugOptions = SceneDebugOptions.Parse(args);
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

    public override void _Process(double delta)
    {
        _debugElapsedSeconds += delta;

        if (_simulationManager == null)
        {
            HandleDebugAutomation(delta);
            return;
        }

        var (totalPeople, driving, walking, stationary) = _simulationManager.GetPopulationStats();
        _ui.UpdateSimInfo(
            _simulationManager.CurrentPeriod(),
            _simulationManager.SimTime,
            totalPeople,
            driving,
            walking,
            stationary);

        if (_simulationManager.TryGetSelectedPersonInfo(out PersonDebugInfo info))
        {
            _ui.UpdateSelectedPerson(info);
        }
        else
        {
            _ui.UpdateSelectedPerson(null);
        }

        HandleDebugAutomation(delta);
    }

    public override void _UnhandledInput(InputEvent @event)
    {
        if (@event is not InputEventMouseButton mouseButton
            || !mouseButton.Pressed)
        {
            return;
        }

        Camera3D? camera = GetViewport().GetCamera3D();
        if (camera == null)
        {
            return;
        }

        if (_sceneDebugOptions.Enabled
            && mouseButton.ButtonIndex == MouseButton.Right
            && TryLogRoadAtCursor(camera, mouseButton.Position))
        {
            GetViewport().SetInputAsHandled();
            return;
        }

        if (_simulationManager == null || mouseButton.ButtonIndex != MouseButton.Left)
        {
            return;
        }

        Vector3 from = camera.ProjectRayOrigin(mouseButton.Position);
        Vector3 to = from + camera.ProjectRayNormal(mouseButton.Position) * 1000.0f;
        var query = PhysicsRayQueryParameters3D.Create(from, to);
        var result = GetWorld3D().DirectSpaceState.IntersectRay(query);

        if (result.Count > 0 && result.TryGetValue("collider", out Variant colliderVariant))
        {
            Node? collider = colliderVariant.AsGodotObject() as Node;
            if (collider != null)
            {
                _simulationManager.TrySelectPersonCollider(collider);
                return;
            }
        }

        _simulationManager.ClearSelectedPerson();
    }

    private bool TryLogRoadAtCursor(Camera3D camera, Vector2 screenPosition)
    {
        if (!_cityGenerator.RoadNetwork.HasValue)
        {
            return false;
        }

        OrganicRoadGenerator.OrganicRoadNetwork network = _cityGenerator.RoadNetwork.Value;
        var projectedProfiles = new List<IReadOnlyList<Vector2>>(network.SegmentProfiles.Count);
        var segmentIndices = new List<int>(network.SegmentProfiles.Count);

        for (int segmentIndex = 0; segmentIndex < network.SegmentProfiles.Count; segmentIndex++)
        {
            List<Vector3> profile = network.SegmentProfiles[segmentIndex];
            var projectedProfile = new List<Vector2>(profile.Count);
            bool visiblePointFound = false;

            foreach (Vector3 point in profile)
            {
                if (camera.IsPositionBehind(point))
                {
                    continue;
                }

                projectedProfile.Add(camera.UnprojectPosition(point));
                visiblePointFound = true;
            }

            if (!visiblePointFound || projectedProfile.Count < 2)
            {
                continue;
            }

            projectedProfiles.Add(projectedProfile);
            segmentIndices.Add(segmentIndex);
        }

        if (!OrganicRoadGenerator.TryFindClosestRoadInScreenSpace(
            projectedProfiles,
            screenPosition,
            maxDistancePixels: 12f,
            out int projectedSegmentIndex,
            out float distancePixels))
        {
            GD.Print($"[debug-road] no_match screen=({screenPosition.X:0.##},{screenPosition.Y:0.##})");
            return false;
        }

        int roadSegmentIndex = segmentIndices[projectedSegmentIndex];
        GD.Print(
            $"{OrganicRoadGenerator.DescribeRoadForDebug(network, roadSegmentIndex)} " +
            $"screen_distance={distancePixels:0.##}");
        return true;
    }

    private void OnGenerateRequested()
    {
        GenerateCity(GD.Randi());
    }

    private void GenerateCity(uint seed)
    {
        _currentSeed = seed;
        _debugAutomationHost = null;
        _ui.SetGenerating(true);
        _cityGenerator.DebugOptions = _sceneDebugOptions;
        _cityGenerator.Generate(seed);

        if (_simulationManager != null)
        {
            _simulationManager.QueueFree();
        }

        if (_cityGenerator.Graph != null && _cityGenerator.PedestrianGraph != null && _cityGenerator.BuildingRegistry != null)
        {
            _simulationManager = new SimulationManager { Name = "SimulationRoot" };
            AddChild(_simulationManager);
            _simulationManager.Init(_cityGenerator.Graph, _cityGenerator.PedestrianGraph, _cityGenerator.BuildingRegistry, seed);
            if (_sceneDebugOptions.Enabled)
            {
                _simulationManager.Paused = true;
            }
        }

        ApplyDebugPresentation();
        StartDebugAutomationIfNeeded();

        _ui.ShowSeed(seed);
        _ui.SetGenerating(false);
    }

    private void OnPauseToggled()
    {
        if (_simulationManager != null)
        {
            _simulationManager.Paused = !_simulationManager.Paused;
        }
    }

    private void OnTimeScaleRequested(float scale)
    {
        if (_simulationManager != null)
        {
            _simulationManager.Paused = false;
            _simulationManager.TimeScale = scale;
        }
    }

    private void OnCongestionToggled(bool visible)
    {
        _simulationManager?.SetCongestionOverlayVisible(visible);
    }

    private void ApplyDebugPresentation()
    {
        if (!_sceneDebugOptions.Enabled)
        {
            return;
        }

        GD.Print(
            $"[debug-scene] options script_file={_sceneDebugOptions.ScriptFilePath ?? "<none>"} " +
            $"autoquit={_sceneDebugOptions.AutoQuitSeconds:0.##}");
    }

    private void StartDebugAutomationIfNeeded()
    {
        if (!_sceneDebugOptions.Enabled || string.IsNullOrWhiteSpace(_sceneDebugOptions.ScriptFilePath))
        {
            return;
        }

        _debugAutomationHost = new DebugAutomationHost(
            _sceneDebugOptions.ScriptFilePath,
            CaptureDebugFrame,
            SetBuildingsVisible,
            SetRoadsVisible,
            FrameCamera,
            PanCamera,
            ZoomCamera,
            ZoomCameraBy,
            RotateCamera,
            LogPerformanceSnapshot,
            ValidateRoadClearance,
            () => _simulationManager?.TotalSimTime ?? 0.0,
            exitCode => GetTree().Quit(exitCode));
        _debugAutomationHost.Start();
    }

    private void HandleDebugAutomation(double delta)
    {
        if (!_sceneDebugOptions.Enabled)
        {
            return;
        }

        if (_sceneDebugOptions.AutoQuitSeconds > 0.0 && _debugElapsedSeconds >= _sceneDebugOptions.AutoQuitSeconds)
        {
            GD.Print($"[debug-scene] auto-quit after {_debugElapsedSeconds:0.00}s");
            GetTree().Quit();
            return;
        }

        _debugAutomationHost?.Tick(delta);
    }

    private void CaptureDebugFrame(string path)
    {
        string outputPath = ResolveOutputPath(path);
        Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);

        var image = GetViewport().GetTexture().GetImage();
        Error error = image.SavePng(outputPath);
        GD.Print($"[debug-scene] capture {(error == Error.Ok ? "saved" : "failed")} path={outputPath} error={error}");
    }

    private static string ResolveOutputPath(string path)
    {
        if (path.StartsWith("res://") || path.StartsWith("user://"))
        {
            return ProjectSettings.GlobalizePath(path);
        }

        return Path.IsPathRooted(path) ? path : Path.GetFullPath(path);
    }

    private void SetBuildingsVisible(bool visible)
    {
        _cityGenerator.GetNodeOrNull<Node3D>("Buildings")?.SetDeferred(Node3D.PropertyName.Visible, visible);
    }

    private void SetRoadsVisible(bool visible)
    {
        _cityGenerator.GetNodeOrNull<Node3D>("Roads")?.SetDeferred(Node3D.PropertyName.Visible, visible);
    }

    private void FrameCamera()
    {
        GetNodeOrNull<CameraRig>("CameraRig")?.ApplyDebugFraming();
    }

    private void PanCamera(float x, float z)
    {
        GetNodeOrNull<CameraRig>("CameraRig")?.DebugPan(x, z);
    }

    private void ZoomCamera(float zoom)
    {
        GetNodeOrNull<CameraRig>("CameraRig")?.DebugZoomTo(zoom);
    }

    private void ZoomCameraBy(float delta)
    {
        GetNodeOrNull<CameraRig>("CameraRig")?.DebugZoomBy(delta);
    }

    private void RotateCamera(float degrees)
    {
        GetNodeOrNull<CameraRig>("CameraRig")?.DebugRotate(degrees);
    }

    private void LogPerformanceSnapshot(string tag)
    {
        double fps = Performance.GetMonitor(Performance.Monitor.TimeFps);
        double process = Performance.GetMonitor(Performance.Monitor.TimeProcess);
        double physics = Performance.GetMonitor(Performance.Monitor.TimePhysicsProcess);
        double visibleObjects = Performance.GetMonitor(Performance.Monitor.RenderTotalObjectsInFrame);
        double primitives = Performance.GetMonitor(Performance.Monitor.RenderTotalPrimitivesInFrame);
        double drawCalls = Performance.GetMonitor(Performance.Monitor.RenderTotalDrawCallsInFrame);
        int pedestrianPathMeshes = _cityGenerator.GetNodeOrNull<Node3D>("PedestrianPaths")?.GetChildCount() ?? 0;
        int peopleVisuals = _simulationManager?.PeopleVisuals.GetChildCount() ?? 0;
        int carVisuals = _simulationManager?.CarVisuals.GetChildCount() ?? 0;
        int trafficLights = _simulationManager?.GetNodeOrNull<Node3D>("TrafficLights")?.GetChildCount() ?? 0;
        int congestionSegments = _simulationManager?.GetNodeOrNull<Node3D>("CongestionOverlay")?.GetChildCount() ?? 0;

        GD.Print(
            $"[debug-profile] tag={tag} fps={fps:0.##} process_ms={process * 1000.0:0.###} " +
            $"physics_ms={physics * 1000.0:0.###} visible_objects={visibleObjects:0} " +
            $"primitives={primitives:0} draw_calls={drawCalls:0} pedestrian_path_meshes={pedestrianPathMeshes} " +
            $"people_visuals={peopleVisuals} car_visuals={carVisuals} traffic_lights={trafficLights} " +
            $"congestion_segments={congestionSegments}");
    }

    private string? ValidateRoadClearance()
    {
        CityGenerator.RoadClearanceReport report = _cityGenerator.ValidateRoadClearance();
        GD.Print(report.Summary);
        return report.ViolationCount == 0 ? null : report.Summary;
    }
}
