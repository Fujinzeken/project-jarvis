$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System;
using System.Speech.Synthesis;
using System.Text;

public static class JarvisSystemTts
{
    private static SpeechSynthesizer synthesizer;

    public static void Run()
    {
        try
        {
            synthesizer = new SpeechSynthesizer();
            synthesizer.SetOutputToDefaultAudioDevice();

            string encoded = Console.ReadLine();
            if (String.IsNullOrWhiteSpace(encoded))
            {
                Emit("error", "No speech text was provided.");
                return;
            }

            string text = Encoding.UTF8.GetString(Convert.FromBase64String(encoded));
            synthesizer.SpeakCompleted += OnSpeakCompleted;
            synthesizer.SpeakAsync(text);

            string command;
            while ((command = Console.ReadLine()) != null)
            {
                switch (command.Trim().ToLowerInvariant())
                {
                    case "pause":
                        if (synthesizer.State == SynthesizerState.Speaking) synthesizer.Pause();
                        break;
                    case "resume":
                        if (synthesizer.State == SynthesizerState.Paused) synthesizer.Resume();
                        break;
                    case "stop":
                        synthesizer.SpeakAsyncCancelAll();
                        return;
                }
            }
        }
        catch (Exception error)
        {
            Emit("error", error.Message);
        }
        finally
        {
            if (synthesizer != null) synthesizer.Dispose();
        }
    }

    private static void OnSpeakCompleted(object sender, SpeakCompletedEventArgs eventArgs)
    {
        if (eventArgs.Error != null) Emit("error", eventArgs.Error.Message);
        else Emit("done", "");
    }

    private static void Emit(string eventName, string message)
    {
        string escaped = (message ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        Console.WriteLine("{\"event\":\"" + eventName + "\",\"message\":\"" + escaped + "\"}");
        Console.Out.Flush();
    }
}
'@

[JarvisSystemTts]::Run()
