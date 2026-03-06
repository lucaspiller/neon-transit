using Godot;
using MoonSharp.Interpreter;
using System;
using System.Collections.Generic;
using System.IO;

namespace NeonTransit;

public sealed class DebugAutomationHost
{
    private readonly string _scriptFilePath;
    private readonly Action<string> _capture;
    private readonly Action<bool> _setBuildingsVisible;
    private readonly Action<bool> _setRoadsVisible;
    private readonly Action _frameCamera;
    private readonly Action<float, float> _panCamera;
    private readonly Action<float> _zoomCamera;
    private readonly Action<float> _zoomByCamera;
    private readonly Action<float> _rotateCamera;
    private readonly Action<string> _profile;
    private readonly Func<string?> _validateRoadClearance;
    private readonly Func<double> _getSimulationTime;
    private readonly Action<int> _exit;
    private readonly Queue<Command> _commands = new();
    private State _state = State.NotStarted;
    private int _remainingWaitFrames;
    private double? _targetSimulationTime;

    public DebugAutomationHost(
        string scriptFilePath,
        Action<string> capture,
        Action<bool> setBuildingsVisible,
        Action<bool> setRoadsVisible,
        Action frameCamera,
        Action<float, float> panCamera,
        Action<float> zoomCamera,
        Action<float> zoomByCamera,
        Action<float> rotateCamera,
        Action<string> profile,
        Func<string?> validateRoadClearance,
        Func<double> getSimulationTime,
        Action<int> exit)
    {
        _scriptFilePath = scriptFilePath;
        _capture = capture;
        _setBuildingsVisible = setBuildingsVisible;
        _setRoadsVisible = setRoadsVisible;
        _frameCamera = frameCamera;
        _panCamera = panCamera;
        _zoomCamera = zoomCamera;
        _zoomByCamera = zoomByCamera;
        _rotateCamera = rotateCamera;
        _profile = profile;
        _validateRoadClearance = validateRoadClearance;
        _getSimulationTime = getSimulationTime;
        _exit = exit;
    }

    public void Start()
    {
        if (_state != State.NotStarted)
        {
            return;
        }

        try
        {
            string fullPath = Path.GetFullPath(_scriptFilePath);
            if (!File.Exists(fullPath))
            {
                Fail($"script file not found: {fullPath}");
                return;
            }

            var script = new MoonSharp.Interpreter.Script();
            script.Globals["log"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "log(message)");
                QueueLog(ReadString(arguments, 0, "log(message)"));
                return DynValue.Nil;
            });
            script.Globals["wait_frames"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "wait_frames(count)");
                QueueWaitFrames(ReadFrameCount(arguments, 0, "wait_frames(count)"));
                return DynValue.Nil;
            });
            script.Globals["wait_sim_time"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "wait_sim_time(seconds)");
                QueueWaitSimulationTime(ReadNumber(arguments, 0, "wait_sim_time(seconds)"));
                return DynValue.Nil;
            });
            script.Globals["capture"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "capture(path)");
                QueueCapture(ReadString(arguments, 0, "capture(path)"));
                return DynValue.Nil;
            });
            script.Globals["profile"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "profile(tag)");
                QueueProfile(ReadString(arguments, 0, "profile(tag)"));
                return DynValue.Nil;
            });
            script.Globals["quit"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 0, "quit()");
                QueueQuit();
                return DynValue.Nil;
            });
            var sceneTable = new Table(script);
            sceneTable["hide_buildings"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "scene.hide_buildings(hidden)");
                QueueSetBuildingsVisible(!ReadBool(arguments, 0, "scene.hide_buildings(hidden)"));
                return DynValue.Nil;
            });
            sceneTable["hide_roads"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "scene.hide_roads(hidden)");
                QueueSetRoadsVisible(!ReadBool(arguments, 0, "scene.hide_roads(hidden)"));
                return DynValue.Nil;
            });
            sceneTable["validate_road_clearance"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 0, "scene.validate_road_clearance()");
                QueueValidateRoadClearance();
                return DynValue.Nil;
            });
            script.Globals["scene"] = DynValue.NewTable(sceneTable);
            var cameraTable = new Table(script);
            cameraTable["frame"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 0, "camera.frame()");
                QueueFrameCamera();
                return DynValue.Nil;
            });
            cameraTable["pan"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 2, "camera.pan(x, z)");
                QueuePanCamera(
                    (float)ReadNumber(arguments, 0, "camera.pan(x, z)"),
                    (float)ReadNumber(arguments, 1, "camera.pan(x, z)"));
                return DynValue.Nil;
            });
            cameraTable["zoom"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "camera.zoom(value)");
                QueueZoomCamera((float)ReadNumber(arguments, 0, "camera.zoom(value)"));
                return DynValue.Nil;
            });
            cameraTable["zoom_by"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "camera.zoom_by(delta)");
                QueueZoomByCamera((float)ReadNumber(arguments, 0, "camera.zoom_by(delta)"));
                return DynValue.Nil;
            });
            cameraTable["rotate"] = DynValue.NewCallback((context, arguments) =>
            {
                RequireArity(arguments, 1, "camera.rotate(degrees)");
                QueueRotateCamera((float)ReadNumber(arguments, 0, "camera.rotate(degrees)"));
                return DynValue.Nil;
            });
            script.Globals["camera"] = DynValue.NewTable(cameraTable);
            script.DoString(File.ReadAllText(fullPath), codeFriendlyName: fullPath);
            _state = State.Running;
        }
        catch (InterpreterException ex)
        {
            Fail(ex.DecoratedMessage ?? ex.Message);
        }
        catch (Exception ex)
        {
            Fail(ex.Message);
        }
    }

    public void Tick(double delta)
    {
        if (_state != State.Running)
        {
            return;
        }

        if (_remainingWaitFrames > 0)
        {
            _remainingWaitFrames--;
            return;
        }

        if (_targetSimulationTime.HasValue)
        {
            if (_getSimulationTime() < _targetSimulationTime.Value)
            {
                return;
            }

            _targetSimulationTime = null;
        }

        if (_commands.Count == 0)
        {
            _state = State.Complete;
            return;
        }

        Command command = _commands.Dequeue();
        switch (command.Kind)
        {
            case CommandKind.Log:
                GD.Print($"[debug-script] {command.Text}");
                break;
            case CommandKind.WaitFrames:
                _remainingWaitFrames = Math.Max(0, (int)command.Number);
                break;
            case CommandKind.WaitSimulationTime:
                _targetSimulationTime = _getSimulationTime() + Math.Max(0.0, command.Number);
                break;
            case CommandKind.Capture:
                _capture(command.Text!);
                break;
            case CommandKind.Profile:
                _profile(command.Text!);
                break;
            case CommandKind.ValidateRoadClearance:
                string? roadClearanceError = _validateRoadClearance();
                if (!string.IsNullOrWhiteSpace(roadClearanceError))
                {
                    Fail(roadClearanceError);
                    return;
                }
                break;
            case CommandKind.SetBuildingsVisible:
                _setBuildingsVisible(command.Bool);
                break;
            case CommandKind.SetRoadsVisible:
                _setRoadsVisible(command.Bool);
                break;
            case CommandKind.FrameCamera:
                _frameCamera();
                break;
            case CommandKind.PanCamera:
                _panCamera(command.X, command.Z);
                break;
            case CommandKind.ZoomCamera:
                _zoomCamera(command.Float);
                break;
            case CommandKind.RotateCamera:
                _rotateCamera(command.Float);
                break;
            case CommandKind.ZoomByCamera:
                _zoomByCamera(command.Float);
                break;
            case CommandKind.Quit:
                GD.Print("[debug-script] quit requested");
                _exit(0);
                _state = State.Complete;
                break;
        }
    }

    private void QueueLog(string message)
    {
        _commands.Enqueue(new Command(CommandKind.Log, message, 0.0));
    }

    private void QueueWaitFrames(int frameCount)
    {
        _commands.Enqueue(new Command(CommandKind.WaitFrames, null, frameCount));
    }

    private void QueueWaitSimulationTime(double seconds)
    {
        _commands.Enqueue(new Command(CommandKind.WaitSimulationTime, null, seconds));
    }

    private void QueueCapture(string path)
    {
        _commands.Enqueue(new Command(CommandKind.Capture, path, 0.0));
    }

    private void QueueProfile(string tag)
    {
        _commands.Enqueue(new Command(CommandKind.Profile, tag, 0.0));
    }

    private void QueueValidateRoadClearance()
    {
        _commands.Enqueue(new Command(CommandKind.ValidateRoadClearance, null, 0.0));
    }

    private void QueueQuit()
    {
        _commands.Enqueue(new Command(CommandKind.Quit, null, 0.0));
    }

    private void QueueSetBuildingsVisible(bool visible)
    {
        _commands.Enqueue(new Command(CommandKind.SetBuildingsVisible, null, 0.0, visible));
    }

    private void QueueSetRoadsVisible(bool visible)
    {
        _commands.Enqueue(new Command(CommandKind.SetRoadsVisible, null, 0.0, visible));
    }

    private void QueueFrameCamera()
    {
        _commands.Enqueue(new Command(CommandKind.FrameCamera, null, 0.0));
    }

    private void QueuePanCamera(float x, float z)
    {
        _commands.Enqueue(new Command(CommandKind.PanCamera, null, 0.0, false, X: x, Z: z));
    }

    private void QueueZoomCamera(float zoom)
    {
        _commands.Enqueue(new Command(CommandKind.ZoomCamera, null, 0.0, false, Float: zoom));
    }

    private void QueueRotateCamera(float degrees)
    {
        _commands.Enqueue(new Command(CommandKind.RotateCamera, null, 0.0, false, Float: degrees));
    }

    private void QueueZoomByCamera(float delta)
    {
        _commands.Enqueue(new Command(CommandKind.ZoomByCamera, null, 0.0, false, Float: delta));
    }

    private void Fail(string message)
    {
        _state = State.Failed;
        GD.PrintErr($"[debug-script] {message}");
        _exit(1);
    }

    private static void RequireArity(CallbackArguments arguments, int expected, string signature)
    {
        if (arguments.Count != expected)
        {
            throw new ScriptRuntimeException($"{signature} expects {expected} argument(s), got {arguments.Count}.");
        }
    }

    private static double ReadNumber(CallbackArguments arguments, int index, string signature)
    {
        if (arguments[index].Type != DataType.Number)
        {
            throw new ScriptRuntimeException($"{signature} expects argument {index + 1} to be a number.");
        }

        return arguments[index].Number;
    }

    private static int ReadFrameCount(CallbackArguments arguments, int index, string signature)
    {
        double value = ReadNumber(arguments, index, signature);
        if (value < 0 || value != Math.Truncate(value))
        {
            throw new ScriptRuntimeException($"{signature} expects argument {index + 1} to be a non-negative integer.");
        }

        return (int)value;
    }

    private static string ReadString(CallbackArguments arguments, int index, string signature)
    {
        if (arguments[index].Type != DataType.String)
        {
            throw new ScriptRuntimeException($"{signature} expects argument {index + 1} to be a string.");
        }

        return arguments[index].CastToString();
    }

    private static bool ReadBool(CallbackArguments arguments, int index, string signature)
    {
        if (arguments[index].Type != DataType.Boolean)
        {
            throw new ScriptRuntimeException($"{signature} expects argument {index + 1} to be a boolean.");
        }

        return arguments[index].Boolean;
    }

    private enum State
    {
        NotStarted,
        Running,
        Complete,
        Failed,
    }

    private readonly record struct Command(
        CommandKind Kind,
        string? Text,
        double Number,
        bool Bool = false,
        float X = 0.0f,
        float Z = 0.0f,
        float Float = 0.0f);

    private enum CommandKind
    {
        Log,
        WaitFrames,
        WaitSimulationTime,
        Capture,
        Profile,
        ValidateRoadClearance,
        SetBuildingsVisible,
        SetRoadsVisible,
        FrameCamera,
        PanCamera,
        ZoomCamera,
        ZoomByCamera,
        RotateCamera,
        Quit,
    }
}
