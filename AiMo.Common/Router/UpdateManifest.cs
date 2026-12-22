// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace AiMo.Common.Router;

internal sealed record UpdateManifest(Version Version, string Tag, string Sha256, long Size, Uri Url, string SourceCommit,
    string Channel = "stable", string KeyId = "", string Platform = "win-x64", Version? MinimumVersion = null,
    string ProtocolVersion = "aimo/v1", string TransactionSchema = "aimo.setup-transaction/v1")
{
    internal bool CompatibleWith(Version installed) => Channel == "stable" && Platform == "win-x64" &&
        ProtocolVersion == "aimo/v1" && TransactionSchema == "aimo.setup-transaction/v1" && (MinimumVersion == null || MinimumVersion <= installed);

    public static UpdateManifest Verify(byte[] data, byte[] signature, string publicKeyPem)
    {
        if (data.Length > 16384 || signature.Length > 1024) throw new InvalidDataException("Update manifest too large.");
        if (publicKeyPem.Length > 16384 || !Regex.IsMatch(publicKeyPem, @"\A-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*\z"))
            throw new InvalidDataException("Only an SPKI public key may be used as update trust.");
        using var key = RSA.Create();
        key.ImportFromPem(publicKeyPem);
        if (key.KeySize < 3072 || !key.VerifyData(data, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pss))
            throw new InvalidDataException("Update signature is invalid.");
        using var document = JsonDocument.Parse(data);
        var root = document.RootElement;
        string[] fields = { "schemaVersion", "version", "tag", "sha256", "size", "url", "sourceCommit", "updateType", "protocolVersion", "channel", "keyId", "platform", "minimumVersion", "transactionSchema" };
        var names = root.EnumerateObject().Select(p => p.Name).ToArray();
        if (names.Length != fields.Length || !names.OrderBy(x => x).SequenceEqual(fields.OrderBy(x => x)))
            throw new InvalidDataException("Invalid update fields.");
        if (root.GetProperty("schemaVersion").GetString() != "aimo.update/v2" || root.GetProperty("updateType").GetString() != "cold") throw new InvalidDataException("Unsupported update contract.");
        string channel = root.GetProperty("channel").GetString() ?? "", keyId = root.GetProperty("keyId").GetString() ?? "";
        string platform = root.GetProperty("platform").GetString() ?? "", minimum = root.GetProperty("minimumVersion").GetString() ?? "";
        string protocol = root.GetProperty("protocolVersion").GetString() ?? "", transaction = root.GetProperty("transactionSchema").GetString() ?? "";
        string expectedKeyId = Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant();
        if (keyId != expectedKeyId || (channel != "stable" && channel != "prerelease") ||
            !Regex.IsMatch(minimum, @"^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$") || !Version.TryParse(minimum, out var minimumVersion) ||
            new[] { platform, protocol, transaction }.Any(v => !Regex.IsMatch(v, "^[A-Za-z0-9][A-Za-z0-9./_-]{0,127}$")))
            throw new InvalidDataException("Invalid update key, channel or compatibility identity.");
        string version = root.GetProperty("version").GetString()!;
        string tag = root.GetProperty("tag").GetString()!;
        string hash = root.GetProperty("sha256").GetString()!;
        string commit = root.GetProperty("sourceCommit").GetString()!;
        long size = root.GetProperty("size").GetInt64();
        if (!Regex.IsMatch(version, @"^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$") || !Version.TryParse(version, out var parsed)
            || !Regex.IsMatch(tag, @"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$") || !Regex.IsMatch(hash, "^[a-f0-9]{64}$")
            || !Regex.IsMatch(commit,"^[a-f0-9]{40}$") || size < 1 || size > 300L * 1024 * 1024)
            throw new InvalidDataException("Invalid update identity.");
        string expected = ProductConfig.UpdateRepository + "/releases/download/" + tag + "/AiMoOutput-Setup.exe";
        if (root.GetProperty("url").GetString() != expected) throw new InvalidDataException("Invalid update origin.");
        return new UpdateManifest(parsed!, tag, hash, size, new Uri(expected), commit, channel, keyId, platform, minimumVersion, protocol, transaction);
    }
}
#endif
