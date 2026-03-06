using NeonTransit.Simulation;
using Xunit;

namespace NeonTransit.Tests;

public class TrafficSystemTests
{
    [Fact]
    public void FollowingModel_KeepsStandstillGapAndTimeGapWithoutOverlap()
    {
        const float speedLimit = 12.0f;
        const float leadSpeed = 0.0f;
        const float dt = 0.1f;

        float followerSpeed = 8.0f;
        float followerDistance = 0.0f;
        float leadDistance = 8.0f;

        for (int step = 0; step < 60; step++)
        {
            float gap = leadDistance - followerDistance;
            float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
                speedLimit,
                followerSpeed,
                gap,
                leadSpeed,
                comfortGapMultiplier: 1.0f);

            followerSpeed = TrafficFollowingModel.AdvanceSpeed(followerSpeed, targetSpeed, dt);
            followerDistance += followerSpeed * dt;
        }

        float finalGap = leadDistance - followerDistance;
        Assert.True(
            finalGap >= TrafficFollowingModel.MinimumStandstillGap - 0.05f,
            $"finalGap={finalGap}");
    }

    [Fact]
    public void FollowingModel_ReducesSpeedWhenTimeGapIsTooSmall()
    {
        float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
            speedLimit: 14.0f,
            currentSpeed: 9.0f,
            gapToLead: 6.0f,
            leadSpeed: 6.0f,
            comfortGapMultiplier: 1.0f);

        Assert.True(targetSpeed < 9.0f, $"targetSpeed={targetSpeed}");
        Assert.True(targetSpeed <= 6.0f, $"targetSpeed={targetSpeed}");
    }

    [Fact]
    public void FollowingModel_AllowsCruisingWhenGapIsComfortable()
    {
        float targetSpeed = TrafficFollowingModel.ComputeTargetSpeed(
            speedLimit: 14.0f,
            currentSpeed: 7.0f,
            gapToLead: 40.0f,
            leadSpeed: 10.0f,
            comfortGapMultiplier: 1.0f);

        Assert.Equal(14.0f, targetSpeed);
    }

    [Fact]
    public void LaneChangeModel_DoesNotAllowPassingOnSmallRoads()
    {
        var edge = new RoadGraph.Edge
        {
            Class = RoadGraph.RoadClass.Small,
            LanesPerDirection = 1,
            OvertakingAllowed = false,
            Length = 40.0f,
        };

        bool canPass = TrafficLaneChangeModel.CanStartPass(
            edge,
            laneIndex: 0,
            gapToLead: 3.0f,
            remainingDistanceBeforeConflict: 30.0f,
            adjacentLaneClear: true);

        Assert.False(canPass);
    }

    [Fact]
    public void LaneChangeModel_AllowsPassingOnlyOnMediumRoadsWithAdjacentSameDirectionLane()
    {
        var mediumEdge = new RoadGraph.Edge
        {
            Class = RoadGraph.RoadClass.Medium,
            LanesPerDirection = 2,
            OvertakingAllowed = true,
            Length = 60.0f,
        };
        var narrowMediumEdge = new RoadGraph.Edge
        {
            Class = RoadGraph.RoadClass.Medium,
            LanesPerDirection = 1,
            OvertakingAllowed = true,
            Length = 60.0f,
        };

        Assert.True(TrafficLaneChangeModel.CanStartPass(
            mediumEdge,
            laneIndex: 0,
            gapToLead: 3.0f,
            remainingDistanceBeforeConflict: 30.0f,
            adjacentLaneClear: true));
        Assert.False(TrafficLaneChangeModel.CanStartPass(
            narrowMediumEdge,
            laneIndex: 0,
            gapToLead: 3.0f,
            remainingDistanceBeforeConflict: 30.0f,
            adjacentLaneClear: true));
    }

    [Fact]
    public void LaneChangeModel_MergesBackWhenReturnLaneIsClear()
    {
        bool shouldMergeBack = TrafficLaneChangeModel.ShouldMergeBack(
            laneIndex: 1,
            returnLaneClear: true,
            remainingDistanceBeforeConflict: 20.0f);

        Assert.True(shouldMergeBack);
    }

    [Fact]
    public void LaneChangeModel_DoesNotStartPassWithoutEnoughMergeBackDistance()
    {
        var edge = new RoadGraph.Edge
        {
            Class = RoadGraph.RoadClass.Medium,
            LanesPerDirection = 2,
            OvertakingAllowed = true,
            Length = 30.0f,
        };

        bool canPass = TrafficLaneChangeModel.CanStartPass(
            edge,
            laneIndex: 0,
            gapToLead: 3.0f,
            remainingDistanceBeforeConflict: 8.0f,
            adjacentLaneClear: true);

        Assert.False(canPass);
    }

    [Fact]
    public void IntersectionCautionModel_DoesNotSlowForTrivialNode()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0 });
        graph.AddNode(new RoadGraph.Node { Id = 1, HasTrafficLight = false, HasCrossTrafficConflict = false });
        graph.AddEdge(new RoadGraph.Edge { Id = 0, FromNodeId = 0, ToNodeId = 1, SpeedLimit = 12.0f });

        float cautionSpeed = TrafficIntersectionCautionModel.GetApproachSpeedLimit(graph, graph.Edges[0], progressAlongEdge: 0.85f);

        Assert.Equal(12.0f, cautionSpeed);
    }

    [Fact]
    public void IntersectionCautionModel_SlowsForSignalisedIntersection()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0 });
        graph.AddNode(new RoadGraph.Node { Id = 1, HasTrafficLight = true, HasCrossTrafficConflict = false });
        graph.AddEdge(new RoadGraph.Edge { Id = 0, FromNodeId = 0, ToNodeId = 1, SpeedLimit = 12.0f });

        float cautionSpeed = TrafficIntersectionCautionModel.GetApproachSpeedLimit(graph, graph.Edges[0], progressAlongEdge: 0.85f);

        Assert.True(cautionSpeed < 12.0f, $"cautionSpeed={cautionSpeed}");
    }

    [Fact]
    public void IntersectionCautionModel_SlowsForUnsignalisedCrossTraffic()
    {
        var graph = new RoadGraph();
        graph.AddNode(new RoadGraph.Node { Id = 0 });
        graph.AddNode(new RoadGraph.Node { Id = 1, HasTrafficLight = false, HasCrossTrafficConflict = true });
        graph.AddEdge(new RoadGraph.Edge { Id = 0, FromNodeId = 0, ToNodeId = 1, SpeedLimit = 12.0f });

        float cautionSpeed = TrafficIntersectionCautionModel.GetApproachSpeedLimit(graph, graph.Edges[0], progressAlongEdge: 0.85f);

        Assert.True(cautionSpeed < 12.0f, $"cautionSpeed={cautionSpeed}");
    }
}
