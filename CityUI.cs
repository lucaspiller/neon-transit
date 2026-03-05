using Godot;
using NeonTransit.Simulation;

namespace NeonTransit;

public partial class CityUI : CanvasLayer
{
    private static readonly Color PanelFill = new(0.01f, 0.03f, 0.07f, 0.82f);
    private static readonly Color PanelBorder = new(0.10f, 0.40f, 0.58f, 0.95f);
    private static readonly Color PanelBorderActive = new(0.97f, 0.58f, 0.14f, 0.95f);
    private static readonly Color BodyText = new(0.78f, 0.90f, 0.98f);
    private static readonly Color MutedText = new(0.45f, 0.72f, 0.84f, 0.72f);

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
        _seedLabel.AddThemeColorOverride("font_color", MutedText);
        _seedLabel.AddThemeFontSizeOverride("font_size", 12);
        container.AddChild(_seedLabel);

        _generateButton = new Button { Text = "Generate City" };
        StyleButton(_generateButton, false);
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
        StylePanel(topRightPanel);

        var topRightContent = new VBoxContainer();
        topRightContent.AddThemeConstantOverride("separation", 8);
        topRightPanel.AddChild(topRightContent);

        _periodLabel = new Label
        {
            Text = "Period: Morning",
        };
        _periodLabel.AddThemeColorOverride("font_color", BodyText);
        topRightContent.AddChild(_periodLabel);

        var speedRow = new HBoxContainer();
        speedRow.AddThemeConstantOverride("separation", 6);
        topRightContent.AddChild(speedRow);

        _pauseButton = new Button { Text = "Pause" };
        StyleButton(_pauseButton, false);
        _pauseButton.Pressed += () => EmitSignal(SignalName.PauseToggled);
        speedRow.AddChild(_pauseButton);

        speedRow.AddChild(MakeSpeedButton("1x", 1.0f));
        speedRow.AddChild(MakeSpeedButton("2x", 2.0f));
        speedRow.AddChild(MakeSpeedButton("4x", 4.0f));

        _congestionButton = new Button { Text = "Congestion: Off" };
        StyleButton(_congestionButton, false);
        _congestionButton.Pressed += OnCongestionPressed;
        topRightContent.AddChild(_congestionButton);

        _statsLabel = new Label
        {
            Text = "0 people | 0 driving | 0 walking | 0 stationary",
            AutowrapMode = TextServer.AutowrapMode.WordSmart,
        };
        _statsLabel.AddThemeColorOverride("font_color", BodyText);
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
        StylePanel(personPanel);

        _personInfoLabel = new Label
        {
            Text = "Click a person to inspect route",
            AutowrapMode = TextServer.AutowrapMode.WordSmart,
        };
        _personInfoLabel.AddThemeColorOverride("font_color", BodyText);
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
        StyleButton(button, false);
        button.Pressed += () => EmitSignal(SignalName.TimeScaleRequested, scale);
        return button;
    }

    private void OnCongestionPressed()
    {
        _congestionVisible = !_congestionVisible;
        _congestionButton.Text = _congestionVisible ? "Congestion: On" : "Congestion: Off";
        StyleButton(_congestionButton, _congestionVisible);
        EmitSignal(SignalName.CongestionToggled, _congestionVisible);
    }

    private static void StylePanel(PanelContainer panel)
    {
        panel.AddThemeStyleboxOverride("panel", MakePanelStyle(false));
    }

    private static void StyleButton(Button button, bool accent)
    {
        button.Flat = true;
        button.AddThemeColorOverride("font_color", BodyText);
        button.AddThemeColorOverride("font_hover_color", BodyText);
        button.AddThemeColorOverride("font_pressed_color", BodyText);
        button.AddThemeStyleboxOverride("normal", MakeButtonStyle(accent, 0.86f));
        button.AddThemeStyleboxOverride("hover", MakeButtonStyle(accent, 1.0f));
        button.AddThemeStyleboxOverride("pressed", MakeButtonStyle(accent, 0.72f));
        button.AddThemeStyleboxOverride("focus", MakeButtonStyle(accent, 1.0f));
    }

    private static StyleBoxFlat MakePanelStyle(bool accent)
    {
        return new StyleBoxFlat
        {
            BgColor = PanelFill,
            BorderColor = accent ? PanelBorderActive : PanelBorder,
            BorderWidthLeft = 1,
            BorderWidthTop = 1,
            BorderWidthRight = 1,
            BorderWidthBottom = 1,
            CornerRadiusTopLeft = 8,
            CornerRadiusTopRight = 8,
            CornerRadiusBottomRight = 8,
            CornerRadiusBottomLeft = 8,
            ContentMarginLeft = 12,
            ContentMarginTop = 10,
            ContentMarginRight = 12,
            ContentMarginBottom = 10,
        };
    }

    private static StyleBoxFlat MakeButtonStyle(bool accent, float fillMultiplier)
    {
        Color border = accent ? PanelBorderActive : NeonMaterials.CoolEdge;
        Color background = PanelFill.Lerp(new Color(0.08f, 0.16f, 0.22f, PanelFill.A), 0.12f * fillMultiplier);
        if (accent)
        {
            background = background.Lerp(new Color(0.20f, 0.12f, 0.03f, PanelFill.A), 0.28f * fillMultiplier);
        }

        return new StyleBoxFlat
        {
            BgColor = background,
            BorderColor = border,
            BorderWidthLeft = 1,
            BorderWidthTop = 1,
            BorderWidthRight = 1,
            BorderWidthBottom = 1,
            CornerRadiusTopLeft = 6,
            CornerRadiusTopRight = 6,
            CornerRadiusBottomRight = 6,
            CornerRadiusBottomLeft = 6,
            ContentMarginLeft = 10,
            ContentMarginTop = 6,
            ContentMarginRight = 10,
            ContentMarginBottom = 6,
        };
    }
}
