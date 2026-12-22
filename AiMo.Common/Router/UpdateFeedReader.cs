// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Router;

// Preserve the signed bytes, not a reserialized interpretation. These are still
// untrusted input at the elevation boundary and must be verified there again.
internal sealed class SignedUpdateCandidate
{
    private readonly byte[] manifestBytes;
    private readonly byte[] signatureBytes;
    internal UpdateManifest Manifest { get; }
    internal byte[] ManifestBytes => (byte[])manifestBytes.Clone();
    internal byte[] SignatureBytes => (byte[])signatureBytes.Clone();

    internal SignedUpdateCandidate(byte[] manifest, byte[] signature, string publicKey)
    {
        manifestBytes = (byte[])manifest.Clone();
        signatureBytes = (byte[])signature.Clone();
        Manifest = UpdateManifest.Verify(manifestBytes, signatureBytes, publicKey);
    }
}

internal static class UpdateFeedReader
{
    internal const string Api = ProductConfig.UpdateApi;
    private const string Downloads = ProductConfig.UpdateRepository + "/releases/download/";
    private const int PageSize = 50, MaxPages = 20;

    internal static UpdateManifest? Highest(IEnumerable<UpdateManifest> manifests, Version installed)
    {
        var versions = new Dictionary<Version, UpdateManifest>();
        foreach (var item in manifests)
        {
            if (!item.CompatibleWith(installed)) continue;
            if (versions.TryGetValue(item.Version, out var prior))
            {
                if (prior.Sha256 != item.Sha256 || prior.Size != item.Size || prior.SourceCommit != item.SourceCommit ||
                    prior.MinimumVersion != item.MinimumVersion || prior.KeyId != item.KeyId)
                    throw new InvalidDataException("同版本存在不同的签名更新内容，拒绝选择。");
                if (string.CompareOrdinal(item.Tag, prior.Tag) >= 0) continue;
            }
            versions[item.Version] = item;
        }
        return versions.Values.Where(m => m.Version > installed).OrderByDescending(m => m.Version).FirstOrDefault();
    }

    internal static async Task<UpdateManifest?> FindAsync(HttpClient client, Version installed, string publicKey,
        IProgress<string> progress, CancellationToken cancellation)
        => (await FindSignedAsync(client, installed, publicKey, progress, cancellation))?.Manifest;

    internal static async Task<SignedUpdateCandidate?> FindSignedAsync(HttpClient client, Version installed, string publicKey,
        IProgress<string> progress, CancellationToken cancellation)
    {
        var verified = new List<UpdateManifest>(); var tags = new HashSet<string>(StringComparer.Ordinal);
        var signed = new Dictionary<string, SignedUpdateCandidate>(StringComparer.Ordinal);
        int seen = 0; int? expectedTotal = null;
        for (int page = 1; page <= MaxPages; page++)
        {
            cancellation.ThrowIfCancellationRequested();
            progress.Report("正在检查更新列表，第 " + page + " 页…");
            using var response = await client.GetAsync(Api + "?per_page=" + PageSize + "&page=" + page, HttpCompletionOption.ResponseHeadersRead, cancellation);
            response.EnsureSuccessStatusCode();
            using var document = JsonDocument.Parse(await ReadLimited(response, 1024 * 1024, cancellation));
            if (document.RootElement.ValueKind != JsonValueKind.Array || document.RootElement.GetArrayLength() > PageSize)
                throw new InvalidDataException("更新列表格式或分页大小无效。");
            int count = document.RootElement.GetArrayLength(); seen += count;
            if (response.Headers.TryGetValues("x-total-count", out var totals))
            {
                var values = totals.ToArray();
                if (values.Length != 1 || !int.TryParse(values[0], out int total) || total < seen || total > PageSize * MaxPages ||
                    (expectedTotal.HasValue && expectedTotal != total)) throw new InvalidDataException("更新列表总数变化或超出上限，请稍后重新检查。");
                expectedTotal = total;
            }
            foreach (var release in document.RootElement.EnumerateArray())
            {
                UniqueProperties(release);
                if (release.GetProperty("draft").GetBoolean() || release.GetProperty("prerelease").GetBoolean()) continue;
                string tag = release.GetProperty("tag_name").GetString() ?? "";
                if (!Regex.IsMatch(tag, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$") || !tags.Add(tag)) throw new InvalidDataException("更新标签无效或分页重复。");
                var assets = release.GetProperty("assets");
                if (assets.ValueKind != JsonValueKind.Array || assets.GetArrayLength() > 256) throw new InvalidDataException("更新资产列表无效。");
                var named = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
                foreach (var asset in assets.EnumerateArray())
                {
                    UniqueProperties(asset);
                    string name = asset.GetProperty("name").GetString() ?? "";
                    if (!named.TryAdd(name, asset)) throw new InvalidDataException("更新资产名称重复。");
                }
                if (!named.TryGetValue("AiMoOutput-Setup.exe", out var installer) || !named.ContainsKey("update.json") || !named.ContainsKey("update.sig")) continue;
                // Do not follow API-supplied attachment URLs. Canonical repository
                // routes are derived from the validated tag and fixed asset names.
                using var manifestResponse = await GetAsset(client, Downloads + tag + "/update.json", cancellation);
                using var signatureResponse = await GetAsset(client, Downloads + tag + "/update.sig", cancellation);
                manifestResponse.EnsureSuccessStatusCode(); signatureResponse.EnsureSuccessStatusCode();
                var candidate = new SignedUpdateCandidate(await ReadLimited(manifestResponse, 16384, cancellation), await ReadLimited(signatureResponse, 1024, cancellation), publicKey);
                var manifest = candidate.Manifest;
                if (manifest.Tag != tag || manifest.Size != installer.GetProperty("size").GetInt64()) throw new InvalidDataException("更新资产与签名身份不匹配。");
                verified.Add(manifest);
                signed.Add(tag, candidate);
            }
            bool linkedNext = response.Headers.TryGetValues("Link", out var links) && links.Any(l => Regex.IsMatch(l, "rel\\s*=\\s*\"next\"", RegexOptions.IgnoreCase));
            bool more = linkedNext || (expectedTotal.HasValue ? seen < expectedTotal.Value : count == PageSize);
            if (!more)
            {
                var selected = Highest(verified, installed);
                return selected == null ? null : signed[selected.Tag];
            }
            if (count == 0) throw new InvalidDataException("更新分页提前结束，拒绝使用不完整列表。");
        }
        throw new InvalidDataException("更新列表超过检查上限，未选择不完整结果。");
    }

    // GitHub answers a release download with one redirect to its asset host. The client does not follow
    // redirects by itself, so only that host is accepted. The signature check still decides on trust.
    private static async Task<HttpResponseMessage> GetAsset(HttpClient client, string url, CancellationToken cancellation)
    {
        var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellation);
        if ((int)response.StatusCode is not (301 or 302 or 307 or 308)) return response;
        var location = response.Headers.Location;
        response.Dispose();
        if (location is not { IsAbsoluteUri: true, Scheme: "https", IsDefaultPort: true, UserInfo: "" } ||
            !location.Host.EndsWith(".githubusercontent.com", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("更新下载跳转到不受信任的地址。");
        return await client.GetAsync(location, HttpCompletionOption.ResponseHeadersRead, cancellation);
    }

    internal static async Task<byte[]> ReadLimited(HttpResponseMessage response, int limit, CancellationToken cancellation)
    {
        if (response.Content.Headers.ContentLength > limit) throw new InvalidDataException("更新元数据过大。");
        using var input = await response.Content.ReadAsStreamAsync(cancellation); using var output = new MemoryStream();
        var buffer = new byte[8192]; int count;
        while ((count = await input.ReadAsync(buffer, cancellation)) != 0)
        {
            if (output.Length + count > limit) throw new InvalidDataException("更新元数据过大。");
            output.Write(buffer, 0, count);
        }
        return output.ToArray();
    }

    private static void UniqueProperties(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object) throw new InvalidDataException("更新对象格式无效。");
        var names = value.EnumerateObject().Select(p => p.Name).ToArray();
        if (names.Length != names.Distinct(StringComparer.Ordinal).Count()) throw new InvalidDataException("更新对象含重复字段。");
    }
}
#endif
