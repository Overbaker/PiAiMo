// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;

namespace AiMo.Router.Tests
{
    public class RouterSupervisorModelTests
    {
        static RouterSupervisorModel Started()
        { var model = new RouterSupervisorModel(10, "pipe"); model.ObserveStarted(20); return model; }
        static RouterStartupRecord Ready => new("ready", 20, 10, "pipe");

        [Theory]
        [InlineData(21, 10, "pipe")]
        [InlineData(20, 11, "pipe")]
        [InlineData(20, 10, "other")]
        public void OnlyTheExpectedChildCanBecomeReady(int pid, int owner, string pipe)
        {
            var model = Started();
            Assert.False(model.ObserveStartup(new("ready", pid, owner, pipe)));
            Assert.Equal(RouterSupervisorPhase.Failed, model.Snapshot().Phase);
            Assert.Equal("startup_identity_mismatch", model.Snapshot().FailureCode);
        }
        [Fact]
        public void ADeadlineCannotBeOverriddenByLateReadiness()
        {
            var late = Started(); late.ObserveTimedOut(); late.ObserveStartup(Ready);
            Assert.Equal(RouterSupervisorPhase.Failed, late.Snapshot().Phase);
            var timely = Started(); timely.ObserveStartup(Ready); timely.ObserveTimedOut();
            Assert.Equal(RouterSupervisorPhase.Ready, timely.Snapshot().Phase);
        }
        [Fact]
        public void ListenerFailureCannotBeHiddenByAnEarlierReadyRecord()
        {
            var model = Started(); model.ObserveStartup(Ready);
            model.ObserveStartup(new("failed", 20, 10, "pipe", "listener_failed"));
            model.ObserveExited(4); model.ObserveStdoutEof(); model.ObserveStderrEof();
            Assert.Equal(RouterSupervisorPhase.Failed, model.Snapshot().Phase);
            Assert.Equal("listener_failed", model.Snapshot().FailureCode);
        }
        [Fact]
        public void ASecondCandidateNeverBecomesTheExternalServiceOwner()
        {
            var model = new RouterSupervisorModel(10, "pipe");
            model.ObserveExited(0); model.ObserveStarted(20);
            model.ObserveStartup(new("existing", 20, 10, "pipe"));
            model.ObserveStdoutEof(); model.ObserveStderrEof();
            Assert.Equal(RouterSupervisorPhase.External, model.Snapshot().Phase);
            Assert.False(model.ObserveStartup(Ready));
            Assert.Equal(RouterSupervisorPhase.Failed, model.Snapshot().Phase);
        }
        [Fact]
        public void APreExistingServiceDoesNotAcquireAChildIdentity()
        {
            var model = new RouterSupervisorModel(10, "pipe"); model.ObserveExternal(); model.ObserveStopping();
            Assert.Equal(RouterSupervisorPhase.External, model.Snapshot().Phase);
            Assert.Equal(0, model.Snapshot().ChildProcessId);
        }
        [Fact]
        public void SuccessExitWithoutAStartupRecordIsNotHealthEvidence()
        {
            var model = Started(); model.ObserveExited(0); model.ObserveStdoutEof(); model.ObserveStderrEof();
            Assert.Equal(RouterSupervisorPhase.Failed, model.Snapshot().Phase);
            Assert.Equal("startup_record_missing", model.Snapshot().FailureCode);
        }
        [Fact]
        public void TerminalEventInterleavingsProduceTheSameResult()
        {
            foreach (int[] order in Permutations(new[] { 0, 1, 2, 3 }))
            {
                if (Array.IndexOf(order, 0) > Array.IndexOf(order, 1)) continue;
                var model = Started();
                foreach (int item in order)
                    switch (item)
                    {
                        case 0: model.ObserveStartup(Ready); break;
                        case 1: model.ObserveStdoutEof(); break;
                        case 2: model.ObserveStderrEof(); break;
                        case 3: model.ObserveExited(0); break;
                    }
                Assert.Equal(RouterSupervisorPhase.Stopped, model.Snapshot().Phase);
            }
        }
        [Fact]
        public void StopIsVisibleUntilTerminationAndDuplicateExitCannotEraseFailure()
        {
            var model = Started(); model.ObserveStartup(Ready); model.ObserveStopping();
            Assert.Equal(RouterSupervisorPhase.Stopping, model.Snapshot().Phase);
            model.ObserveExited(7); model.ObserveExited(0); model.ObserveStdoutEof(); model.ObserveStderrEof();
            Assert.Equal(7, model.Snapshot().ExitCode);
            Assert.Equal(RouterSupervisorPhase.Failed, model.Snapshot().Phase);
        }
        static IEnumerable<int[]> Permutations(int[] values)
        {
            if (values.Length == 0) { yield return []; yield break; }
            foreach (int value in values)
                foreach (int[] suffix in Permutations(values.Where(item => item != value).ToArray()))
                    yield return new[] { value }.Concat(suffix).ToArray();
        }
    }
}
