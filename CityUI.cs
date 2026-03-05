using Godot;
using NeonTransit.Simulation;

namespace NeonTransit;

public partial class CityUI : CanvasLayer
{
    private Button _generateButton = null!;
    private Label _seedLabel = null!;
    private Label _periodLabel = null!;
    private Label _statsLabel = null!;
    private Button _pauseButton = null!;
    private Button _congestionButton = null!;
    private Label _personInfoLabel = null!;
    private bool _congestionVisible;

    [Signal]
    public delegate void GenerateRequestedEventHandler();

    [Signal]
    public delegate void PauseToggledEventHandler();

    [Signal]
    public delegate void TimeScaleRequestedEventHandler(float scale);

    [Signal]
    public delegate void CongestionToggledEventHandler(bool visible);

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

        var topRightPanel = new PanelContainer();
        topRightPanel.AnchorLeft = 1.0f;
        topRightPanel.AnchorTop = 0.0f;
        topRightPanel.AnchorRight = 1.0f;
        topRightPanel.AnchorBottom = 0.0f;
        topRightPanel.OffsetLeft = -280;
        topRightPanel.OffsetTop = 20;
        topRightPanel.OffsetRight = -20;
        topRightPanel.OffsetBottom = 170;

        var topRightContent = new VBoxContainer();
        topRightContent.AddThemeConstantOverride("separation", 8);
        topRightPanel.AddChild(topRightContent);

        _periodLabel = new Label
        {
            Text = "Period: Morning",
        };
        topRightContent.AddChild(_periodLabel);

        var speedRow = new HBoxContainer();
        speedRow.AddThemeConstantOverride("separation", 6);
        topRightContent.AddChild(speedRow);

        _pauseButton = new Button { Text = "Pause" };
        _pauseButton.Pressed += () => EmitSignal(SignalName.PauseToggled);
        speedRow.AddChild(_pauseButton);

        speedRow.AddChild(MakeSpeedButton("1x", 1.0f));
        speedRow.AddChild(MakeSpeedButton("2x", 2.0f));
        speedRow.AddChild(MakeSpeedButton("4x", 4.0f));

        _congestionButton = new Button { Text = "Congestion: Off" };
        _congestionButton.Pressed += OnCongestionPressed;
        topRightContent.AddChild(_congestionButton);

        _statsLabel = new Label
        {
            Text = "0 people | 0 driving | 0 walking | 0 stationary",
            AutowrapMode = TextServer.AutowrapMode.WordSmart,
        };
        topRightContent.AddChild(_statsLabel);

        AddChild(topRightPanel);

        var personPanel = new PanelContainer();
        personPanel.AnchorLeft = 0.0f;
        personPanel.AnchorTop = 0.0f;
        personPanel.AnchorRight = 0.0f;
        personPanel.AnchorBottom = 0.0f;
        personPanel.OffsetLeft = 20;
        personPanel.OffsetTop = 20;
        personPanel.OffsetRight = 260;
        personPanel.OffsetBottom = 140;

        _personInfoLabel = new Label
        {
            Text = "Click a person to inspect route",
            AutowrapMode = TextServer.AutowrapMode.WordSmart,
        };
        personPanel.AddChild(_personInfoLabel);
        AddChild(personPanel);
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

    public void UpdateSimInfo(DayPeriod period, float simTime, int totalPeople, int driving, int walking, int stationary)
    {
        _periodLabel.Text = $"Period: {period} ({simTime:0}s)";
        _statsLabel.Text = $"{totalPeople} people | {driving} driving | {walking} walking | {stationary} stationary";
    }

    public void UpdateSelectedPerson(PersonDebugInfo? info)
    {
        if (info == null)
        {
            _personInfoLabel.Text = "Click a person to inspect route";
            return;
        }

        _personInfoLabel.Text =
            $"Home: {info.Value.HomeBuildingId}\n" +
            $"Work: {info.Value.WorkplaceBuildingId}\n" +
            $"Activity: {info.Value.Activity}\n" +
            $"Destination: {info.Value.CurrentDestination}\n" +
            $"Mode: {info.Value.TravelMode}";
    }

    private void OnGeneratePressed()
    {
        EmitSignal(SignalName.GenerateRequested);
    }

    private Button MakeSpeedButton(string label, float scale)
    {
        var button = new Button { Text = label };
        button.Pressed += () => EmitSignal(SignalName.TimeScaleRequested, scale);
        return button;
    }

    private void OnCongestionPressed()
    {
        _congestionVisible = !_congestionVisible;
        _congestionButton.Text = _congestionVisible ? "Congestion: On" : "Congestion: Off";
        EmitSignal(SignalName.CongestionToggled, _congestionVisible);
    }
}
