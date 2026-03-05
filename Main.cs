using Godot;

namespace NeonTransit;

public partial class Main : Node3D
{
    public override void _Ready()
    {
        GD.Print("Neon Transit booted.");
    }
}
