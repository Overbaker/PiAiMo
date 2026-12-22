// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace AiMo.Router.Tests;

public class SignedUpdateCandidateTests
{
    [Fact]
    public void OriginalSignedBytesSurviveInputAndOutputMutation()
    {
        using var key = RSA.Create(3072);
        string pem = key.ExportSubjectPublicKeyInfoPem();
        byte[] manifest = Encoding.UTF8.GetBytes(" \n" + JsonSerializer.Serialize(new
        {
            schemaVersion = "aimo.update/v2", version = "2026.9.15.9", tag = "v9",
            sha256 = new string('a', 64), size = 1024,
            url = "https://github.com/Overbaker/PiAiMo/releases/download/v9/AiMoOutput-Setup.exe",
            sourceCommit = new string('b', 40), updateType = "cold", protocolVersion = "aimo/v1",
            channel = "stable", keyId = Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant(),
            platform = "win-x64", minimumVersion = "0.0.0.0", transactionSchema = "aimo.setup-transaction/v1"
        }) + "\n");
        byte[] signature = key.SignData(manifest, HashAlgorithmName.SHA256, RSASignaturePadding.Pss);
        byte[] expected = (byte[])manifest.Clone();
        var candidate = new SignedUpdateCandidate(manifest, signature, pem);
        Array.Clear(manifest); Array.Clear(signature);
        Array.Clear(candidate.ManifestBytes); Array.Clear(candidate.SignatureBytes);
        Assert.Equal(expected, candidate.ManifestBytes);
        Assert.Equal(candidate.Manifest, UpdateManifest.Verify(candidate.ManifestBytes, candidate.SignatureBytes, pem));
        byte[] tampered = candidate.ManifestBytes; tampered[0] = (byte)'x';
        Assert.Throws<InvalidDataException>(() => new SignedUpdateCandidate(tampered, candidate.SignatureBytes, pem));
    }
}
