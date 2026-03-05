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
    [Export] public float ZoomSmoothing = 12.0f;
    [Export] public float MinZoom = 10.0f;
    [Export] public float MaxZoom = 80.0f;
    [Export] public float InitialZoom = 40.0f;
    [Export] public float CameraPitch = -45.0f;

    private Camera3D _camera = null!;
    private float _currentZoom;
    private float _targetZoom;
    private bool _isPanning;

    public override void _Ready()
    {
        _currentZoom = InitialZoom;
        _targetZoom = InitialZoom;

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
                _targetZoom = Mathf.Max(MinZoom, _targetZoom - ZoomSpeed);
                GetViewport().SetInputAsHandled();
            }
            else if (mb.ButtonIndex == MouseButton.WheelDown)
            {
                _targetZoom = Mathf.Min(MaxZoom, _targetZoom + ZoomSpeed);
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
        float zoomWeight = 1.0f - Mathf.Exp(-ZoomSmoothing * (float)delta);
        _currentZoom = Mathf.Lerp(_currentZoom, _targetZoom, zoomWeight);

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

        UpdateCameraTransform();
    }

    private void UpdateCameraTransform()
    {
        // Position camera at an offset from the pivot, looking down at CameraPitch.
        float pitchRad = Mathf.DegToRad(CameraPitch);
        var offset = new Vector3(0, -Mathf.Sin(pitchRad) * _currentZoom, Mathf.Cos(pitchRad) * _currentZoom);
        _camera.Position = offset;
        _camera.RotationDegrees = new Vector3(CameraPitch, 0, 0);
    }
}
