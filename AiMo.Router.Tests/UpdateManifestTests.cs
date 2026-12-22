// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiMo.Common.Router;
using System.Diagnostics;
using System.Text.Json.Nodes;

namespace AiMo.Router.Tests;

public class UpdateManifestTests
{
    [Fact]
    public async Task NodeSignerAndDotnetVerifierAgreeOnV2IdentityAndCompatibility()
    {
        string root = Path.Combine(Path.GetTempPath(), "aimo-sign-fixture-" + Guid.NewGuid().ToString("N"));
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(root);
        else Directory.CreateDirectory(root, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        try
        {
            using var key = RSA.Create(3072);
            string privatePath = Path.Combine(root, "fixture-only.pem"), installer = Path.Combine(root, "fixture.exe"), prefix = Path.Combine(root, "update");
            File.WriteAllText(privatePath, key.ExportPkcs8PrivateKeyPem());
            File.WriteAllBytes(installer, [0x4d, 0x5a, 1, 2, 3]); // algorithm fixture, not an executable release
            var start = new ProcessStartInfo("node") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (string arg in new[] { AiMo.TestSupport.RepoLayout.RootPath("scripts", "sign-windows-update.mjs"), installer, privatePath,
                "2026.9.15.9", "v2026.9.15.9", new string('b', 40), prefix, "stable", "2026.9.15.1" }) start.ArgumentList.Add(arg);
            using var process = Process.Start(start)!;
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            try { await process.WaitForExitAsync(deadline.Token); }
            catch { if (!process.HasExited) process.Kill(); throw; }
            Assert.Equal(0, process.ExitCode);
            byte[] bytes = File.ReadAllBytes(prefix + ".json"), signature = File.ReadAllBytes(prefix + ".sig");
            string publicPem = key.ExportSubjectPublicKeyInfoPem();
            var result = UpdateManifest.Verify(bytes, signature, publicPem);
            Assert.Equal("stable", result.Channel); Assert.True(result.CompatibleWith(new Version(2026, 9, 15, 1)));
            Assert.False(result.CompatibleWith(new Version(2026, 9, 14, 1)));
            Assert.Equal(Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant(), result.KeyId);
            Assert.Throws<InvalidDataException>(() => UpdateManifest.Verify(bytes, signature, key.ExportPkcs8PrivateKeyPem()));
            foreach (string field in new[] { "keyId", "schemaVersion" })
            {
                var changed = JsonNode.Parse(bytes)!.AsObject(); changed[field] = field == "keyId" ? new string('c', 64) : "aimo.update/v1";
                byte[] malformed = Encoding.UTF8.GetBytes(changed.ToJsonString());
                Assert.Throws<InvalidDataException>(() => UpdateManifest.Verify(malformed, key.SignData(malformed, HashAlgorithmName.SHA256, RSASignaturePadding.Pss), publicPem));
            }
            var missing = JsonNode.Parse(bytes)!.AsObject(); missing.Remove("channel");
            byte[] absent = Encoding.UTF8.GetBytes(missing.ToJsonString());
            Assert.Throws<InvalidDataException>(() => UpdateManifest.Verify(absent, key.SignData(absent, HashAlgorithmName.SHA256, RSASignaturePadding.Pss), publicPem));
        }
        finally { Directory.Delete(root, true); }
    }

    [Fact]
    public void SignedManifestPinsIdentityOriginAndBytes()
    {
        using var key = RSA.Create(3072);
        byte[] data = JsonSerializer.SerializeToUtf8Bytes(new { schemaVersion="aimo.update/v2",version="2026.9.10.1",tag="v2026.9.10.1",
            sha256=new string('a',64),size=1024,url="https://github.com/Overbaker/PiAiMo/releases/download/v2026.9.10.1/AiMoOutput-Setup.exe",
            sourceCommit=new string('b',40),updateType="cold",protocolVersion="aimo/v1", channel="stable",
            keyId=Convert.ToHexString(SHA256.HashData(key.ExportSubjectPublicKeyInfo())).ToLowerInvariant(), platform="win-x64",
            minimumVersion="2026.9.1.0",transactionSchema="aimo.setup-transaction/v1" });
        byte[] signature = key.SignData(data,HashAlgorithmName.SHA256,RSASignaturePadding.Pss);
        var result = UpdateManifest.Verify(data,signature,key.ExportSubjectPublicKeyInfoPem());
        Assert.Equal(new Version(2026,9,10,1),result.Version);
        data[10] ^= 1;
        Assert.Throws<InvalidDataException>(() => UpdateManifest.Verify(data,signature,key.ExportSubjectPublicKeyInfoPem()));
    }
    [Fact]
    public void WrongSigningKeyIsRejected()
    {
        using var signer = RSA.Create(3072); using var stranger = RSA.Create(3072);
        byte[] data = Encoding.UTF8.GetBytes("{}");
        byte[] signature = signer.SignData(data,HashAlgorithmName.SHA256,RSASignaturePadding.Pss);
        Assert.Throws<InvalidDataException>(() => UpdateManifest.Verify(data,signature,stranger.ExportSubjectPublicKeyInfoPem()));
    }
}
