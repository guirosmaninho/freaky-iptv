using LibVLCSharp.Shared;

var verifyRuntime = args.Length == 1 && args[0] == "--verify-runtime";
// --stdout writes the transport stream to standard output, so the host serves
// it from a listener it bound itself and no local port has to be reserved.
var stdoutOutput = args.Length == 1 && args[0] == "--stdout";
var streamUrl = Environment.GetEnvironmentVariable("IPTV_PROXY_SOURCE_URL");
var portText = Environment.GetEnvironmentVariable("IPTV_PROXY_PORT");

var outputKey = Environment.GetEnvironmentVariable("IPTV_PROXY_OUTPUT_KEY");
var port = 0;
if (!verifyRuntime && string.IsNullOrWhiteSpace(streamUrl))
{
    Console.Error.WriteLine("Missing IPTV_PROXY_SOURCE_URL.");
    return 2;
}
if (!verifyRuntime && !stdoutOutput && (!int.TryParse(portText, out port) ||
    port <= 0 || port > 65535 || outputKey?.Length != 48 || !outputKey.All(Uri.IsHexDigit)))
{
    Console.Error.WriteLine("Missing IPTV_PROXY_PORT or IPTV_PROXY_OUTPUT_KEY.");
    return 2;
}

using var stopSignal = new ManualResetEventSlim(false);

Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    stopSignal.Set();
};

try
{
    if (OperatingSystem.IsMacOS())
        Core.Initialize(Path.Combine(AppContext.BaseDirectory, "vlc", "lib"));
    else
        Core.Initialize();

    if (verifyRuntime)
    {
        using var runtime = new LibVLC("--quiet", "--ignore-config", "--no-plugins-cache", "--no-video", "--no-audio", "--no-lua");
        Console.WriteLine($"LibVLC runtime {runtime.Version} loaded successfully.");
        return 0;
    }

    var libVlcOptions = new List<string>
    {
        "--ignore-config",
        "--no-plugins-cache",
        "--avcodec-hw=any",
        "--http-reconnect",
        // No --http-continuous: it makes the HTTP access re-read an HLS
        // playlist forever instead of reaching its end and fetching segments.
        "--http-host=127.0.0.1",
        "--network-caching=2500",
        "--live-caching=2500",
        "--file-caching=1000",
        "--clock-jitter=0",
        "--clock-synchro=0",
        "--no-video-title-show"
    };

    using var libVlc = new LibVLC(libVlcOptions.ToArray());
    using var mediaPlayer = new MediaPlayer(libVlc);
    using var media = new Media(libVlc, new Uri(streamUrl!));

    // Transcode audio only. Pass through the original video track without x264 encoder. Mux as TS.
    var output = stdoutOutput
        ? "std{access=file,mux=ts,dst=-}"
        : $"std{{access=http{{mime=video/MP2T}},mux=ts,dst=127.0.0.1:{port}/{outputKey}/stream}}";
    media.AddOption($":sout=#transcode{{acodec=mp4a,ab=192,channels=2,samplerate=48000}}:{output}");
    media.AddOption(":sout-keep");
    media.AddOption(":network-caching=3000");
    media.AddOption(":live-caching=3000");
    media.AddOption(":avcodec-hw=any");
    media.AddOption(":http-user-agent=VLC/3.0.18 LibVLC/3.0.18");
    media.AddOption(":http-reconnect");
    media.AddOption(":no-video-title-show");
    
    mediaPlayer.EncounteredError += (_, _) =>
    {
        Console.Error.WriteLine("LibVLC encountered a playback error.");
        stopSignal.Set();
    };

    mediaPlayer.EndReached += (_, _) =>
    {
        Console.Error.WriteLine("LibVLC stream ended.");
        stopSignal.Set();
    };

    if (!mediaPlayer.Play(media))
    {
        Console.Error.WriteLine("LibVLC refused to start playback.");
        return 3;
    }

    // Standard output carries media in --stdout mode; status goes to stderr.
    Console.Error.WriteLine("LibVLC proxy started.");

    var stdinMonitor = Task.Run(() =>
    {
        try
        {
            while (Console.In.Read() >= 0)
            {
                // Keep reading until the parent process closes stdin.
            }
        }
        catch
        {
            // Treat stdin errors as parent shutdown.
        }

        stopSignal.Set();
    });

    stopSignal.Wait();
    mediaPlayer.Stop();
    await stdinMonitor.WaitAsync(TimeSpan.FromSeconds(1)).ConfigureAwait(false);
    return 0;
}
catch (TimeoutException)
{
    return 0;
}
catch (Exception)
{
    Console.Error.WriteLine("LibVLC could not process the stream.");
    return 1;
}
