using Godot;
using MoonSharp.Interpreter;
using System;
using System.IO;

namespace NeonTransit;

public sealed class DebugAutomationHost
{
    private readonly string _scriptFilePath;
    private readonly Action _quit;
    private State _state = State.NotStarted;

    public DebugAutomationHost(string scriptFilePath, Action quit)
    {
        _scriptFilePath = scriptFilePath;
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
            script.Globals["log"] = (Action<string>)Log;
            script.Globals["quit"] = (Action)RequestQuit;
            script.DoString(File.ReadAllText(fullPath), codeFriendlyName: fullPath);
            _state = State.Complete;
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
    }

    private void Log(string message)
    {
        GD.Print($"[debug-script] {message}");
    }

    private void RequestQuit()
    {
        GD.Print("[debug-script] quit requested");
        _quit();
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
        Complete,
        Failed,
    }
}
