// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using AiMo.Common.IO;

namespace AiMo.Compile.Tests
{
    public class AtomicJsonFileTests : IDisposable
    {
        readonly string _dir;

        public AtomicJsonFileTests()
        {
            _dir = Path.Combine(Path.GetTempPath(), "aimo-atomic-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_dir);
        }

        public void Dispose()
        {
            try { Directory.Delete(_dir, recursive: true); } catch { /* best-effort */ }
        }

        static ExecutionReport SampleReport(int i) => new ExecutionReport
        {
            RunId = Guid.NewGuid(),
            Status = ExecutionStatus.Succeeded,
            Summary = "report-" + i,
            Prints = Enumerable.Range(0, i % 50).Select(n => "line " + n).ToArray(),
        };

        [Fact]
        public async Task WritesCompleteParseableJson()
        {
            string path = Path.Combine(_dir, "r.json");
            ExecutionReport report = SampleReport(3);
            await AtomicJsonFile.WriteNewAsync(path, report);

            ExecutionReport back = ControlJson.Deserialize<ExecutionReport>(File.ReadAllText(path))!;
            Assert.Equal(report.RunId, back.RunId);
            Assert.Equal(report.Summary, back.Summary);
        }

        [Fact]
        public async Task RejectsOverwriteOfExistingTarget()
        {
            string path = Path.Combine(_dir, "once.json");
            await AtomicJsonFile.WriteNewAsync(path, SampleReport(1));
            await Assert.ThrowsAnyAsync<IOException>(() => AtomicJsonFile.WriteNewAsync(path, SampleReport(2)));
        }

        [Fact]
        public async Task NoTempResidueAfterRejectedOverwrite()
        {
            string path = Path.Combine(_dir, "clean.json");
            await AtomicJsonFile.WriteNewAsync(path, SampleReport(1));
            try { await AtomicJsonFile.WriteNewAsync(path, SampleReport(2)); } catch (IOException) { }

            string[] leftovers = Directory.GetFiles(_dir, "*.tmp");
            Assert.Empty(leftovers);
        }

        [Fact]
        public async Task ConcurrentWriters_ExactlyOneWinner_FinalFileIsWinnerContent()
        {
            for (int round = 0; round < 20; round++)
            {
                string path = Path.Combine(_dir, $"race-{round}.json");
                ExecutionReport[] reports = Enumerable.Range(0, 8).Select(SampleReport).ToArray();
                var candidateJson = reports.Select(ControlJson.Serialize).ToHashSet();

                bool[] results = await Task.WhenAll(reports.Select(r => Task.Run(async () =>
                {
                    try { await AtomicJsonFile.WriteNewAsync(path, r); return true; }
                    catch (IOException) { return false; }
                })));

                Assert.Equal(1, results.Count(ok => ok));
                string finalJson = File.ReadAllText(path);
                Assert.Contains(finalJson, candidateJson);
                Assert.NotNull(ControlJson.Deserialize<ExecutionReport>(finalJson));
            }
        }

        [Fact]
        public async Task ConcurrentReader_NeverObservesHalfWrite()
        {
            string path = Path.Combine(_dir, "poll.json");
            ExecutionReport report = SampleReport(45);
            Task writer = Task.Run(async () =>
            {
                await Task.Delay(5);
                await AtomicJsonFile.WriteNewAsync(path, report);
            });

            for (int i = 0; i < 3000; i++)
            {
                if (!File.Exists(path)) continue;
                string json;
                try { json = File.ReadAllText(path); }
                catch (IOException) { continue; }
                if (json.Length > 0)
                {
                    Assert.NotNull(ControlJson.Deserialize<ExecutionReport>(json));
                }
            }

            await writer;
            Assert.NotNull(ControlJson.Deserialize<ExecutionReport>(File.ReadAllText(path)));
        }
    }
}
