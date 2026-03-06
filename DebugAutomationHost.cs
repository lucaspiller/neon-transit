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
    private readonly Action<float> _rotateCamera;
    private readonly Action _quit;
    private readonly Queue<Command> _commands = new();
    private State _state = State.NotStarted;
    private double _remainingWaitSeconds;

    public DebugAutomationHost(
        string scriptFilePath,
        Action<string> capture,
        Action<bool> setBuildingsVisible,
        Action<bool> setRoadsVisible,
        Action frameCamera,
        Action<float, float> panCamera,
        Action<float> zoomCamera,
        Action<float> rotateCamera,
        Action quit)
    {
        _scriptFilePath = scriptFilePath;
        _capture = capture;
        _setBuildingsVisible = setBuildingsVisible;
        _setRoadsVisible = setRoadsVisible;
        _frameCamera = frameCamera;
        _panCamera = panCamera;
        _zoomCamera = zoomCamera;
        _rotateCamera = rotateCamera;
        _quit = quit;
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
                QueueLog(arguments[0].CastToString());
                return DynValue.Nil;
            });
            script.Globals["wait"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueWait(arguments[0].Number);
                return DynValue.Nil;
            });
            script.Globals["capture"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueCapture(arguments[0].CastToString());
                return DynValue.Nil;
            });
            script.Globals["quit"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueQuit();
                return DynValue.Nil;
            });
            var sceneTable = new Table(script);
            sceneTable["hide_buildings"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueSetBuildingsVisible(!arguments[0].Boolean);
                return DynValue.Nil;
            });
            sceneTable["hide_roads"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueSetRoadsVisible(!arguments[0].Boolean);
                return DynValue.Nil;
            });
            script.Globals["scene"] = DynValue.NewTable(sceneTable);
            var cameraTable = new Table(script);
            cameraTable["frame"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueFrameCamera();
                return DynValue.Nil;
            });
            cameraTable["pan"] = DynValue.NewCallback((context, arguments) =>
            {
                QueuePanCamera((float)arguments[0].Number, (float)arguments[1].Number);
                return DynValue.Nil;
            });
            cameraTable["zoom"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueZoomCamera((float)arguments[0].Number);
                return DynValue.Nil;
            });
            cameraTable["rotate"] = DynValue.NewCallback((context, arguments) =>
            {
                QueueRotateCamera((float)arguments[0].Number);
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

        if (_remainingWaitSeconds > 0.0)
        {
            _remainingWaitSeconds = Math.Max(0.0, _remainingWaitSeconds - delta);
            return;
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
            case CommandKind.Wait:
                _remainingWaitSeconds = Math.Max(0.0, command.Number);
                break;
            case CommandKind.Capture:
                _capture(command.Text!);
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
            case CommandKind.Quit:
                GD.Print("[debug-script] quit requested");
                _quit();
                _state = State.Complete;
                break;
        }
    }

    private void QueueLog(string message)
    {
        _commands.Enqueue(new Command(CommandKind.Log, message, 0.0));
    }

    private void QueueWait(double seconds)
    {
        _commands.Enqueue(new Command(CommandKind.Wait, null, seconds));
    }

    private void QueueCapture(string path)
    {
        _commands.Enqueue(new Command(CommandKind.Capture, path, 0.0));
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

    private void Fail(string message)
    {
        _state = State.Failed;
        GD.PrintErr($"[debug-script] {message}");
        _quit();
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
        Wait,
        Capture,
        SetBuildingsVisible,
        SetRoadsVisible,
        FrameCamera,
        PanCamera,
        ZoomCamera,
        RotateCamera,
        Quit,
    }
}
