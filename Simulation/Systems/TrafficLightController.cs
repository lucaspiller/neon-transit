using Godot;
using System.Collections.Generic;

namespace NeonTransit.Simulation;

public class TrafficLightController
{
    private const uint TrafficLightSeedSalt = 0xCAFE;

    public struct LightState
    {
        public int NodeId;
        public int GreenGroup;
        public float CycleTimer;
        public float CycleDuration;
    }

    public Dictionary<int, LightState> Lights { get; } = new();

    public void Init(RoadGraph graph, uint seed)
    {
        Lights.Clear();

        var rng = new RandomNumberGenerator();
        rng.Seed = seed ^ TrafficLightSeedSalt;

        for (int i = 0; i < graph.Nodes.Count; i++)
        {
            RoadGraph.Node node = graph.Nodes[i];
            if (!node.HasTrafficLight)
            {
                continue;
            }

            Lights[node.Id] = new LightState
            {
                NodeId = node.Id,
                GreenGroup = 0,
                CycleTimer = rng.RandfRange(0.0f, 15.0f),
                CycleDuration = rng.RandfRange(10.0f, 20.0f),
            };
        }
    }

    public void Tick(float dt)
    {
        var keys = new List<int>(Lights.Keys);
        foreach (int nodeId in keys)
        {
            LightState state = Lights[nodeId];
            state.CycleTimer += dt;
            if (state.CycleTimer >= state.CycleDuration)
            {
                state.CycleTimer -= state.CycleDuration;
                state.GreenGroup = 1 - state.GreenGroup;
            }

            Lights[nodeId] = state;
        }
    }

    public bool IsGreen(int nodeId, int fromEdgeId, RoadGraph graph)
    {
        if (!Lights.TryGetValue(nodeId, out LightState state))
        {
            return true;
        }

        var edge = graph.Edges[fromEdgeId];
        bool isHorizontal = Mathf.Abs(edge.Direction.X) > Mathf.Abs(edge.Direction.Z);
        int edgeGroup = isHorizontal ? 0 : 1;
        return edgeGroup == state.GreenGroup;
    }
}
