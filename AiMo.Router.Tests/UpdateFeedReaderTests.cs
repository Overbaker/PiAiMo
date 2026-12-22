// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;

namespace AiMo.Router.Tests;

public class UpdateFeedReaderTests
{
    private sealed class ProgressSink : IProgress<string> { public void Report(string value) { } }
    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> route) : HttpMessageHandler
    {
        internal List<string> Requested { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellation)
        { cancellation.ThrowIfCancellationRequested(); Requested.Add(request.RequestUri!.AbsoluteUri); return Task.FromResult(route(request)); }
    }
    private static object Release(string tag, bool prerelease = false) => new
    {
        draft = false, prerelease, tag_name = tag,
        assets = new[] { "AiMoOutput-Setup.exe", "update.json", "update.sig" }.Select(name => new { name, size = 1024, browser_download_url = "https://untrusted.invalid/ignored" }).ToArray(),
    };
    private static HttpResponseMessage Page(object[] rows, int total, bool next = false)
    {
        var result = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(rows)) };
        result.Headers.Add("x-total-count", total.ToString());
        if (next) result.Headers.Add("Link", "<https://untrusted.invalid/page>; rel=\"next\"");
        return result;
    }
    private static byte[] Manifest(string tag, string version, string keyId, char hash = 'a') => JsonSerializer.SerializeToUtf8Bytes(new
    {
        schemaVersion = "aimo.update/v2", version, tag, sha256 = new string(hash, 64), size = 1024,
        url = AiMo.Common.ProductConfig.UpdateRepository + "/releases/download/" + tag + "/AiMoOutput-Setup.exe",
        sourceCommit = new string('b', 40), updateType = "cold", protocolVersion = "aimo/v1", channel = "stable", keyId,
        platform = "win-x64", minimumVersion = "0.0.0.0", transactionSchema = "aimo.setup-transaction/v1",
    });
    private static UpdateManifest Candidate(int revision, char hash = 'a') => new(new Version(2026, 9, 15, revision), "v" + revision,
        new string(hash, 64), 1024, new Uri(AiMo.Common.ProductConfig.UpdateRepository + "/releases/download/v" + revision + "/AiMoOutput-Setup.exe"), new string('b', 40));

    [Fact]
    public void HighestIsIndependentOfFeedOrderAndNeverDowngrades()
    {
        Assert.Equal(Candidate(9), UpdateFeedReader.Highest([Candidate(2), Candidate(9), Candidate(5)], new Version(2026, 9, 15, 1)));
        Assert.Null(UpdateFeedReader.Highest([Candidate(2), Candidate(5)], new Version(2026, 9, 15, 5)));
        Assert.Throws<InvalidDataException>(() => UpdateFeedReader.Highest([Candidate(5), Candidate(5, 'c')], new Version(2026, 9, 15, 1)));
    }

    [Fact]
    public void SignedChannelPlatformAndCompatibilityFilterBeforeSelection()
    {
        var installed = new Version(2026, 9, 15, 1);
        var selected = UpdateFeedReader.Highest([
            Candidate(9) with { Channel = "prerelease" }, Candidate(8) with { Platform = "win-arm64" },
            Candidate(7) with { MinimumVersion = new Version(2027, 1, 1, 0) }, Candidate(6) with { ProtocolVersion = "aimo/v2" },
            Candidate(5) with { TransactionSchema = "unknown/v2" }, Candidate(2)], installed);
        Assert.Equal(Candidate(2), selected);
    }

    [Fact]
    public async Task ShortServerPagesAreFollowedAndAllCandidatesAreSignedBeforeSelection()
    {
        using var key = RSA.Create(3072);
        string keyId = Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant();
        var manifests = new Dictionary<string, byte[]> { ["v2"] = Manifest("v2", "2026.9.15.2", keyId), ["v9"] = Manifest("v9", "2026.9.15.9", keyId) };
        using var handler = new Handler(request =>
        {
            string url = request.RequestUri!.AbsoluteUri;
            if (url == UpdateFeedReader.Api + "?per_page=50&page=1") return Page([Release("v2"), Release("preview", true)], 3, true);
            if (url == UpdateFeedReader.Api + "?per_page=50&page=2") return Page([Release("v9")], 3);
            string[] parts = request.RequestUri.Segments; string tag = parts[^2].TrimEnd('/');
            byte[] bytes = manifests[tag];
            if (url.EndsWith("update.sig", StringComparison.Ordinal)) bytes = key.SignData(bytes, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
        });
        using var client = new HttpClient(handler);
        var selected = await UpdateFeedReader.FindAsync(client, new Version(2026, 9, 15, 1), key.ExportSubjectPublicKeyInfoPem(), new ProgressSink(), default);
        Assert.Equal("v9", selected!.Tag);
        Assert.Equal(6, handler.Requested.Count);
        Assert.All(handler.Requested, uri => Assert.True(uri.StartsWith(UpdateFeedReader.Api, StringComparison.Ordinal) || uri.StartsWith(AiMo.Common.ProductConfig.UpdateRepository, StringComparison.Ordinal), uri));
        Assert.DoesNotContain(handler.Requested, uri => uri.Contains("preview", StringComparison.Ordinal) || uri.EndsWith(".exe", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("https://release-assets.githubusercontent.com/", true)]
    [InlineData("https://untrusted.invalid/", false)]
    [InlineData("http://release-assets.githubusercontent.com/", false)]
    [InlineData("https://githubusercontent.com.untrusted.invalid/", false)]
    public async Task AssetRedirectsAreFollowedOnlyToTheGitHubAssetHost(string host, bool accepted)
    {
        using var key = RSA.Create(3072);
        string keyId = Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant();
        byte[] manifest = Manifest("v2", "2026.9.15.2", keyId);
        using var handler = new Handler(request =>
        {
            string url = request.RequestUri!.AbsoluteUri;
            if (url.StartsWith(UpdateFeedReader.Api, StringComparison.Ordinal)) return Page([Release("v2")], 1);
            if (!url.StartsWith(host, StringComparison.Ordinal))
            {
                var redirect = new HttpResponseMessage(HttpStatusCode.Found);
                redirect.Headers.Location = new Uri(host + request.RequestUri.Segments[^1]);
                return redirect;
            }
            byte[] bytes = url.EndsWith("update.sig", StringComparison.Ordinal) ? key.SignData(manifest, HashAlgorithmName.SHA256, RSASignaturePadding.Pss) : manifest;
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
        });
        using var client = new HttpClient(handler);
        var find = () => UpdateFeedReader.FindAsync(client, new Version(2026, 9, 15, 1), key.ExportSubjectPublicKeyInfoPem(), new ProgressSink(), default);
        if (accepted) Assert.Equal("v2", (await find())!.Tag);
        else
        {
            await Assert.ThrowsAsync<InvalidDataException>(find);
            Assert.DoesNotContain(handler.Requested, uri => uri.StartsWith(host, StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task InvalidSignatureCannotFallBackToAnEarlierCandidate()
    {
        using var key = RSA.Create(3072);
        using var handler = new Handler(request => request.RequestUri!.AbsoluteUri.StartsWith(UpdateFeedReader.Api, StringComparison.Ordinal)
            ? Page([Release("v2")], 1)
            : new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(request.RequestUri.AbsoluteUri.EndsWith(".sig", StringComparison.Ordinal) ? new byte[384] : Manifest("v2", "2026.9.15.2", new string('a', 64))) });
        using var client = new HttpClient(handler);
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateFeedReader.FindAsync(client, new Version(2026, 9, 15, 1), key.ExportSubjectPublicKeyInfoPem(), new ProgressSink(), default));
    }

    [Fact]
    public async Task ChangedTotalsAndTruncatedListsAreNotTreatedAsComplete()
    {
        int calls = 0;
        using var handler = new Handler(_ => ++calls == 1 ? Page([Release("preview", true)], 2) : Page([], 3));
        using var client = new HttpClient(handler);
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateFeedReader.FindAsync(client, new Version(1, 0), "unused", new ProgressSink(), default));
        Assert.Equal(2, calls);
    }

    [Fact]
    public async Task PaginationBoundFailsInsteadOfChoosingFromPartialResults()
    {
        using var handler = new Handler(_ => Page(Enumerable.Range(0, 50).Select(i => Release("p" + i, true)).ToArray(), 1000, true));
        using var client = new HttpClient(handler);
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateFeedReader.FindAsync(client, new Version(1, 0), "unused", new ProgressSink(), default));
        Assert.Equal(20, handler.Requested.Count);
    }

    [Fact]
    public async Task CancellationBeforeCheckMakesNoRequests()
    {
        using var handler = new Handler(_ => throw new Exception("Must not request")); using var client = new HttpClient(handler);
        using var cancellation = new CancellationTokenSource(); cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => UpdateFeedReader.FindAsync(client, new Version(1, 0), "unused", new ProgressSink(), cancellation.Token));
        Assert.Empty(handler.Requested);
    }

    [Fact]
    public async Task BoundedMetadataRejectsOversizeBeforeParsing()
    {
        using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(new byte[33]) };
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateFeedReader.ReadLimited(response, 32, default));
    }
}
