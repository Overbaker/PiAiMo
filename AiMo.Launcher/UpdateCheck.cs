// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Net.Http;
using System.IO;
using AiMo.Common.Router;
using AiMo.Common.Localization;

namespace AiMo.Launcher;

internal sealed record AvailableUpdate(string Tag, string ReleasePage);

internal sealed class UpdateConfigurationException : Exception
{
    public Func<string> Text { get; }
    public UpdateConfigurationException(Func<string> text) : base(text()) { Text = text; }
}

// Check only. Until the protected install handoff (U.10/U.12) exists, a cached
// installer has no consumer, so the user installs from the release page.
internal static class UpdateCheck
{
    const string ReleasePages = AiMo.Common.ProductConfig.UpdateRepository + "/releases/tag/";
    static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromMinutes(2), DefaultRequestHeaders = { { "User-Agent", "PiAiMo" } } };

    public static async Task<AvailableUpdate?> Check(string? installedTag, IProgress<string> progress, CancellationToken cancellation)
    {
        string trustPath = Path.Combine(AppContext.BaseDirectory, "update-public.pem");
        if (!File.Exists(trustPath)) throw new UpdateConfigurationException(() => LauncherText.UpdateKeyMissing);
        string publicKey = File.ReadAllText(trustPath);
        if (!Version.TryParse(installedTag, out var installedVersion)) throw new UpdateConfigurationException(() => LauncherText.InstalledVersionInvalid);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(TimeSpan.FromMinutes(2));
        var candidate = await UpdateFeedReader.FindSignedAsync(Client, installedVersion, publicKey, progress, timeout.Token);
        // The feed reader has already restricted the tag to [A-Za-z0-9._-].
        return candidate == null ? null : new AvailableUpdate(candidate.Manifest.Tag, ReleasePages + candidate.Manifest.Tag);
    }

    // Earlier Launchers downloaded a full installer into a fresh directory here
    // on every start and never used it.
    public static void RemoveLegacyDownloads()
    {
        string directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AiMo", "Updates");
        try { if (Directory.Exists(directory)) Directory.Delete(directory, true); }
        catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { }
    }
}
