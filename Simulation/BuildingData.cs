using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public enum BuildingType
{
    Residential,
    Commercial,
    Leisure,
}

public struct BuildingInfo
{
    public int Id;
    public BuildingType Type;
    public Vector3 Position;
    /// <summary>Nearest road graph node id.</summary>
    public int NearestNodeId;
    /// <summary>Pedestrian graph access node id for entering this building.</summary>
    public int PedestrianNodeId;
    /// <summary>How many people can live, work, or visit here.</summary>
    public int Capacity;
}

public class BuildingRegistry
{
    public List<BuildingInfo> All { get; } = new();
    public List<int> Residential { get; } = new();
    public List<int> Commercial { get; } = new();
    public List<int> Leisure { get; } = new();

    public void Add(BuildingInfo info)
    {
        All.Add(info);
        switch (info.Type)
        {
            case BuildingType.Residential:
                Residential.Add(info.Id);
                break;
            case BuildingType.Commercial:
                Commercial.Add(info.Id);
                break;
            case BuildingType.Leisure:
                Leisure.Add(info.Id);
                break;
        }
    }
}
