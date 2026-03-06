using Godot;

namespace NeonTransit;

/// <summary>
/// Fixed-angle isometric camera with pan, stepped rotation, and scroll zoom.
/// Parent this node in the scene; it manages its own Camera3D child.
/// </summary>
public partial class CameraRig : Node3D
{
    [Export] public float PanSpeed = 72.0f;
    [Export] public float ZoomSpeed = 6.0f;
    [Export] public float ZoomSmoothing = 12.0f;
    [Export] public float RotationStepDegrees = 45.0f;
    [Export] public float RotationSmoothing = 12.0f;
    [Export] public float MinZoom = 28.0f;
    [Export] public float MaxZoom = 260.0f;
    [Export] public float InitialZoom = 132.0f;
    [Export] public float CameraPitch = -45.0f;

    private Camera3D _camera = null!;
    private float _currentZoom;
    private float _targetZoom;
    private float _currentYaw;
    private float _targetYaw;
    private bool _isPanning;

    public override void _Ready()
    {
        _currentZoom = InitialZoom;
        _targetZoom = InitialZoom;
        _currentYaw = RotationDegrees.Y;
        _targetYaw = RotationDegrees.Y;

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
            Vector3 right = GetPlanarRight();
            Vector3 forward = GetPlanarForward();
            var pan = ((-right * mm.Relative.X) + (forward * mm.Relative.Y)) * PanSpeed * 0.005f;
            Position += pan;
            GetViewport().SetInputAsHandled();
        }

        if (@event is InputEventKey keyEvent && keyEvent.Pressed && !keyEvent.Echo)
        {
            if (keyEvent.Keycode == Key.Q)
            {
                _targetYaw += RotationStepDegrees;
                GetViewport().SetInputAsHandled();
            }
            else if (keyEvent.Keycode == Key.E)
            {
                _targetYaw -= RotationStepDegrees;
                GetViewport().SetInputAsHandled();
            }
        }
    }

    public override void _Process(double delta)
    {
        float zoomWeight = 1.0f - Mathf.Exp(-ZoomSmoothing * (float)delta);
        _currentZoom = Mathf.Lerp(_currentZoom, _targetZoom, zoomWeight);
        float rotationWeight = 1.0f - Mathf.Exp(-RotationSmoothing * (float)delta);
        _currentYaw = Mathf.RadToDeg(Mathf.LerpAngle(
            Mathf.DegToRad(_currentYaw),
            Mathf.DegToRad(_targetYaw),
            rotationWeight));

        // WASD pan
        var input = Vector3.Zero;
        Vector3 forward = GetPlanarForward();
        Vector3 right = GetPlanarRight();
        if (Input.IsKeyPressed(Key.W) || Input.IsKeyPressed(Key.Up))    input += forward;
        if (Input.IsKeyPressed(Key.S) || Input.IsKeyPressed(Key.Down))  input -= forward;
        if (Input.IsKeyPressed(Key.A) || Input.IsKeyPressed(Key.Left))  input -= right;
        if (Input.IsKeyPressed(Key.D) || Input.IsKeyPressed(Key.Right)) input += right;

        if (input != Vector3.Zero)
        {
            input = input.Normalized();
            Position += input * PanSpeed * (float)delta;
        }

        UpdateCameraTransform();
    }

    public void ApplyDebugFraming()
    {
        Position = Vector3.Zero;
        float framingZoom = Mathf.Lerp(InitialZoom, MaxZoom, 0.72f);
        _currentZoom = framingZoom;
        _targetZoom = framingZoom;
        _currentYaw = 0.0f;
        _targetYaw = 0.0f;
        CameraPitch = -54.0f;
        UpdateCameraTransform();
    }

    public void DebugPan(float x, float z)
    {
        Position += new Vector3(x, 0.0f, z);
    }

    public void DebugZoomTo(float zoom)
    {
        _targetZoom = Mathf.Clamp(zoom, MinZoom, MaxZoom);
        _currentZoom = _targetZoom;
        UpdateCameraTransform();
    }

    public void DebugZoomBy(float delta)
    {
        DebugZoomTo(_targetZoom + delta);
    }

    public void DebugRotate(float degrees)
    {
        _targetYaw += degrees;
    }

    private void UpdateCameraTransform()
    {
        RotationDegrees = new Vector3(0, _currentYaw, 0);

        // Position camera at an offset from the pivot, looking down at CameraPitch.
        float pitchRad = Mathf.DegToRad(CameraPitch);
        var offset = new Vector3(0, -Mathf.Sin(pitchRad) * _currentZoom, Mathf.Cos(pitchRad) * _currentZoom);
        _camera.Position = offset;
        _camera.RotationDegrees = new Vector3(CameraPitch, 0, 0);
    }

    private Vector3 GetPlanarForward()
    {
        var forward = -Transform.Basis.Z;
        forward.Y = 0;
        return forward.Normalized();
    }

    private Vector3 GetPlanarRight()
    {
        var right = Transform.Basis.X;
        right.Y = 0;
        return right.Normalized();
    }
}
