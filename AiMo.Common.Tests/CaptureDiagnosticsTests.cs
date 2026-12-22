// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Common.Capture;

namespace AiMo.Common.Tests;

public class CaptureDiagnosticsTests
{
    static readonly DateTime Utc = new(2026, 10, 20, 14, 4, 0, DateTimeKind.Utc);

    [Fact]
    public void FormatsOnlyEventMetadataAndExplicit1409()
    {
        string line = CaptureDiagnostics.Format(Utc, 12, 7, CaptureLogEvent.Register, "hotkey_unavailable", 1409, 0x1234, 10, 0x41);
        Assert.StartsWith("2026-10-20T14:04:00.0000000Z pid=12 thread=7 event=Register", line);
        Assert.Contains("win32=1409 hwnd=0x1234 modifiers=0xA key=0x41", line);
        Assert.Contains("hotkey=Ctrl+Win+A", line);
        Assert.Contains("ERROR_HOTKEY_ALREADY_REGISTERED 被其他程序占用", line);
        Assert.Equal(1, line.Count(c => c == '\n'));
        string hostile = CaptureDiagnostics.Format(Utc, 1, 1, (CaptureLogEvent)999, "secret model\r\nimage bytes");
        Assert.Contains("event=Unknown code=unexpected", hostile);
        Assert.DoesNotContain("secret", hostile);
        Assert.Equal(1, hostile.Count(c => c == '\n'));
    }

    [Fact]
    public void RotationUsesBytesAndKeepsExactlyOnePreviousFile()
    {
        string directory = Path.Combine(Path.GetTempPath(), "aimo-capture-log-" + Guid.NewGuid().ToString("N"));
        string path = Path.Combine(directory, "rhino-capture.log");
        try
        {
            Directory.CreateDirectory(directory);
            string first = CaptureDiagnostics.Format(Utc, 1, 2, CaptureLogEvent.Register, "hotkey_unavailable", 1409);
            int bytes = Encoding.UTF8.GetByteCount(first);
            Assert.True(bytes > first.Length);
            Assert.False(CaptureDiagnostics.ShouldRotate(CaptureDiagnostics.MaximumBytes - bytes, bytes));
            Assert.True(CaptureDiagnostics.ShouldRotate(CaptureDiagnostics.MaximumBytes - bytes + 1, bytes));
            File.WriteAllBytes(path, new byte[CaptureDiagnostics.MaximumBytes - bytes]);
            CaptureDiagnostics.Append(path, Utc, 1, 2, CaptureLogEvent.Register, "hotkey_unavailable", 1409);
            Assert.Equal(CaptureDiagnostics.MaximumBytes, new FileInfo(path).Length);
            Assert.False(File.Exists(path + ".1"));
            CaptureDiagnostics.Append(path, Utc, 1, 2, CaptureLogEvent.HotkeyReceived, "hotkey");
            Assert.Equal(CaptureDiagnostics.MaximumBytes, new FileInfo(path + ".1").Length);
            Assert.Contains("event=HotkeyReceived", File.ReadAllText(path));
            File.WriteAllBytes(path, new byte[CaptureDiagnostics.MaximumBytes]);
            CaptureDiagnostics.Append(path, Utc, 1, 2, CaptureLogEvent.Unregister, "ok");
            Assert.Equal(2, Directory.GetFiles(directory).Length);
            Assert.Contains("event=Unregister", File.ReadAllText(path));
            Assert.True(new FileInfo(path).Length < CaptureDiagnostics.MaximumBytes);
        }
        finally { if (Directory.Exists(directory)) Directory.Delete(directory, true); }
    }

    [Fact]
    public void ConcurrentWritersKeepCompleteLines()
    {
        string directory = Path.Combine(Path.GetTempPath(), "aimo-capture-log-" + Guid.NewGuid().ToString("N"));
        string path = Path.Combine(directory, "rhino-capture.log");
        try
        {
            Parallel.For(0, 50, n => CaptureDiagnostics.Append(path, Utc, 1, n, CaptureLogEvent.CaptureResult, "ok"));
            var lines = File.ReadAllLines(path);
            Assert.Equal(50, lines.Length);
            Assert.All(lines, line => Assert.Contains("event=CaptureResult code=ok", line));
        }
        finally { if (Directory.Exists(directory)) Directory.Delete(directory, true); }
    }
}
