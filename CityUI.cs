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
