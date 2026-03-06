using Arch.Core;
using Godot;

namespace NeonTransit.Simulation;

public class TrafficSystem
{
    private readonly SimulationManager _sim;

    private const float OvertakeGap = 5.0f;

    public TrafficLightController Lights { get; } = new();

    public TrafficSystem(SimulationManager sim)
    {
        _sim = sim;
    }

    public void InitLights(uint seed)
    {
        Lights.Init(_sim.Graph, seed);
    }

    public void Tick(float dt)
    {
        Lights.Tick(dt);
        UpdateCongestion();
        MoveCars(dt, BuildSnapshots());
    }

    private void MoveCars(float dt, Dictionary<int, List<CarSnapshot>> snapshotsByEdge)
    {
        var query = new QueryDescription().WithAll<Car, Route, SimPosition, SimVelocity>();
        _sim.EcsWorld.Query(in query, (Entity entity, ref Car car, ref Route route, ref SimPosition position, ref SimVelocity velocity) =>
        {
            if (route.Mode != TravelMode.Driving || route.EdgeIds.Count == 0)
            {
                return;
            }

            if (route.CurrentEdgeIndex >= route.EdgeIds.Count)
            {
                car.Speed = 0.0f;
                velocity.Value = Vector3.Zero;
                return;
            }

            int edgeId = route.EdgeIds[route.CurrentEdgeIndex];
            RoadGraph.Edge edge = _sim.Graph.Edges[edgeId];
            float targetSpeed = edge.SpeedLimit;

            if (snapshotsByEdge.TryGetValue(edgeId, out List<CarSnapshot>? snapshots))
            {
                CarSnapshot? ahead = FindCarAhead(snapshots, car.LaneIndex, route.ProgressAlongEdge);
                if (ahead.HasValue)
                {
                    float gap = (ahead.Value.Progress - route.ProgressAlongEdge) * edge.Length;
                    float followSpeed = TrafficFollowingModel.ComputeTargetSpeed(
                        edge.SpeedLimit,
                        car.Speed,
                        gap,
                        ahead.Value.Speed,
                        car.ComfortGapMultiplier);
                    targetSpeed = Mathf.Min(targetSpeed, followSpeed);

                    if (targetSpeed < edge.SpeedLimit)
                    {
                        float remainingDistanceBeforeConflict = (1.0f - route.ProgressAlongEdge) * edge.Length;
                        if (TrafficLaneChangeModel.CanStartPass(
                            edge,
                            car.LaneIndex,
                            gap,
                            remainingDistanceBeforeConflict,
                            LaneHasGap(snapshots, car.LaneIndex + 1, route.ProgressAlongEdge, edge.Length)))
                        {
                            car.LaneIndex = 1;
                            car.IsPassing = true;
                        }
                    }
                }
            }

            float remainingDistance = (1.0f - route.ProgressAlongEdge) * edge.Length;
            if (car.IsPassing && TrafficLaneChangeModel.ShouldMergeBack(
                car.LaneIndex,
                LaneHasGap(snapshotsByEdge.GetValueOrDefault(edgeId) ?? new List<CarSnapshot>(), 0, route.ProgressAlongEdge, edge.Length),
                remainingDistance))
            {
                car.LaneIndex = 0;
                car.IsPassing = false;
            }

            targetSpeed = Mathf.Min(
                targetSpeed,
                TrafficIntersectionCautionModel.GetApproachSpeedLimit(_sim.Graph, edge, route.ProgressAlongEdge));

            if (route.ProgressAlongEdge > 0.8f && !Lights.IsGreen(edge.ToNodeId, edgeId, _sim.Graph))
            {
                targetSpeed = 0.0f;
            }

            car.Speed = TrafficFollowingModel.AdvanceSpeed(car.Speed, targetSpeed, dt);

            float distanceThisFrame = car.Speed * dt;
            route.ProgressAlongEdge += edge.Length > 0.0f ? distanceThisFrame / edge.Length : 1.0f;

            while (route.ProgressAlongEdge >= 1.0f && route.CurrentEdgeIndex < route.EdgeIds.Count)
            {
                route.ProgressAlongEdge -= 1.0f;
                route.CurrentEdgeIndex++;
                if (route.CurrentEdgeIndex < route.EdgeIds.Count)
                {
                    edgeId = route.EdgeIds[route.CurrentEdgeIndex];
                    edge = _sim.Graph.Edges[edgeId];
                    car.CurrentEdgeId = edge.Id;
                    if (!edge.OvertakingAllowed || edge.LanesPerDirection < 2)
                    {
                        car.LaneIndex = 0;
                        car.IsPassing = false;
                    }
                }
            }

            if (route.CurrentEdgeIndex >= route.EdgeIds.Count)
            {
                position.Value = GetArrivalStopPosition(edge, route.DestinationPosition, car.LaneIndex);
                car.Speed = 0.0f;
                velocity.Value = Vector3.Zero;
                return;
            }

            float t = Mathf.Clamp(route.ProgressAlongEdge, 0.0f, 1.0f);
            position.Value = GetEdgePosition(edge, t, car.LaneIndex);
            velocity.Value = edge.Direction * car.Speed;
        });
    }

    private Vector3 GetArrivalStopPosition(RoadGraph.Edge edge, Vector3 destinationPosition, int laneIndex)
    {
        Vector3 edgeVector = edge.End - edge.Start;
        float edgeLengthSquared = edgeVector.LengthSquared();
        float t = 1.0f;

        if (edgeLengthSquared > 0.001f)
        {
            t = Mathf.Clamp(edgeVector.Dot(destinationPosition - edge.Start) / edgeLengthSquared, 0.0f, 1.0f);
        }

        return GetEdgePosition(edge, t, laneIndex);
    }

    private Vector3 GetEdgePosition(RoadGraph.Edge edge, float t, int laneIndex)
    {
        Vector3 worldPosition = edge.Start.Lerp(edge.End, t);
        worldPosition += edge.Perpendicular * GetLaneOffset(laneIndex, edge.LanesForward);
        return worldPosition;
    }

    private float GetLaneOffset(int laneIndex, int totalLanes)
    {
        float laneWidth = 0.8f;
        float roadHalfWidth = totalLanes * laneWidth * 0.5f;
        return -roadHalfWidth + laneWidth * 0.5f + laneIndex * laneWidth;
    }

    private void UpdateCongestion()
    {
        var carCounts = new int[_sim.Graph.Edges.Count];

        var query = new QueryDescription().WithAll<Car>();
        _sim.EcsWorld.Query(in query, (ref Car car) =>
        {
            if (car.CurrentEdgeId >= 0 && car.CurrentEdgeId < carCounts.Length)
            {
                carCounts[car.CurrentEdgeId]++;
            }
        });

        for (int i = 0; i < _sim.Congestion.Length; i++)
        {
            _sim.Congestion[i] = 1.0f + carCounts[i] * 0.3f;
        }
    }

    private Dictionary<int, List<CarSnapshot>> BuildSnapshots()
    {
        var snapshotsByEdge = new Dictionary<int, List<CarSnapshot>>();
        var query = new QueryDescription().WithAll<Car, Route>();
        _sim.EcsWorld.Query(in query, (ref Car car, ref Route route) =>
        {
            if (route.Mode != TravelMode.Driving || route.CurrentEdgeIndex >= route.EdgeIds.Count)
            {
                return;
            }

            int edgeId = route.EdgeIds[route.CurrentEdgeIndex];
            if (!snapshotsByEdge.TryGetValue(edgeId, out List<CarSnapshot>? list))
            {
                list = new List<CarSnapshot>();
                snapshotsByEdge[edgeId] = list;
            }

            list.Add(new CarSnapshot
            {
                LaneIndex = car.LaneIndex,
                Progress = route.ProgressAlongEdge,
                Speed = car.Speed,
            });
        });

        return snapshotsByEdge;
    }

    private static CarSnapshot? FindCarAhead(List<CarSnapshot> snapshots, int laneIndex, float progress)
    {
        CarSnapshot? best = null;
        float bestDelta = float.MaxValue;

        foreach (CarSnapshot snapshot in snapshots)
        {
            if (snapshot.LaneIndex != laneIndex || snapshot.Progress <= progress)
            {
                continue;
            }

            float delta = snapshot.Progress - progress;
            if (delta < bestDelta)
            {
                best = snapshot;
                bestDelta = delta;
            }
        }

        return best;
    }

    private static bool LaneHasGap(List<CarSnapshot> snapshots, int laneIndex, float progress, float edgeLength)
    {
        foreach (CarSnapshot snapshot in snapshots)
        {
            if (snapshot.LaneIndex != laneIndex)
            {
                continue;
            }

            float gap = Mathf.Abs(snapshot.Progress - progress) * edgeLength;
            if (gap < OvertakeGap)
            {
                return false;
            }
        }

        return true;
    }

    private struct CarSnapshot
    {
        public int LaneIndex;
        public float Progress;
        public float Speed;
    }
}
