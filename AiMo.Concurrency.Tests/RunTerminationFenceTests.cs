// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using CsCheck;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    public class RunTerminationFenceTests
    {
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task BothProducerAndEveryWorkTicketMustFinish(bool producerFirst)
        {
            var fence = new RunTerminationFence();
            IDisposable first = fence.AcquireWork();
            IDisposable second = fence.AcquireWork();
            if (producerFirst) fence.CompleteProducer();
            first.Dispose();
            first.Dispose();
            Assert.False(fence.IsCompleted);
            second.Dispose();
            Assert.Equal(producerFirst, fence.IsCompleted);
            fence.CompleteProducer();
            await fence.Completion.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Throws<InvalidOperationException>(() => fence.AcquireWork());
        }

        [Fact]
        public async Task ConcurrentDuplicateTicketReturnsCannotHideOutstandingWork()
        {
            var fence = new RunTerminationFence();
            IDisposable first = fence.AcquireWork();
            IDisposable last = fence.AcquireWork();
            fence.CompleteProducer();
            await Task.WhenAll(Enumerable.Range(0, 32).Select(_ => Task.Run(first.Dispose)));
            Assert.False(fence.IsCompleted);
            last.Dispose();
            Assert.True(fence.IsCompleted);
        }

        [Fact]
        public void CancelledQueuedCallbackIsProvablyNoOpEvenIfItNeverArrives()
        {
            var fence = new RunTerminationFence();
            var work = new ScheduledWorkTicket(fence);
            fence.CompleteProducer();
            Assert.True(work.CancelBeforeStart());
            Assert.True(fence.IsCompleted);
            Assert.False(work.TryStart());
            Assert.False(work.CancelBeforeStart());
        }

        [Fact]
        public void RunningWorkKeepsTicketAfterCancellationAndProducerReport()
        {
            var fence = new RunTerminationFence();
            var work = new ScheduledWorkTicket(fence);
            Assert.True(work.TryStart());
            Assert.False(work.CancelBeforeStart());
            fence.CompleteProducer();
            Assert.False(fence.IsCompleted);
            work.Complete();
            Assert.True(fence.IsCompleted);
        }

        [Fact]
        public void EarlierSolutionEndDoesNotCompleteNewQueuedWork()
        {
            var fence = new RunTerminationFence();
            var work = new ScheduledWorkTicket(fence);
            work.Complete();
            fence.CompleteProducer();
            Assert.False(fence.IsCompleted);
            Assert.True(work.TryStart());
            Assert.False(fence.IsCompleted);
            work.Complete();
            Assert.True(fence.IsCompleted);
        }

        [Fact]
        public async Task ConcurrentStartAndCancelHaveExactlyOneWinner()
        {
            for (int i = 0; i < 150; i++)
            {
                var fence = new RunTerminationFence();
                var work = new ScheduledWorkTicket(fence);
                fence.CompleteProducer();
                bool[] results = await Task.WhenAll(
                    Task.Run(work.TryStart), Task.Run(work.CancelBeforeStart));
                Assert.NotEqual(results[0], results[1]);
                Assert.Equal(results[1], fence.IsCompleted);
                work.Complete();
                Assert.True(fence.IsCompleted);
                Assert.False(work.TryStart());
            }
        }

        [Fact]
        public void ScheduledCallbackPermutationsFollowObservableTerminationModel() =>
            Gen.Int[0, 3].Array[1, 100].Sample(operations =>
            {
                var fence = new RunTerminationFence();
                var work = new ScheduledWorkTicket(fence);
                bool producerReturned = false;
                int state = 0; // 0: queued, 1: running, 2: finished or prevented from starting.
                foreach (int operation in operations)
                {
                    switch (operation)
                    {
                        case 0:
                            producerReturned = true;
                            fence.CompleteProducer();
                            break;
                        case 1:
                            Assert.Equal(state == 0, work.TryStart());
                            if (state == 0) state = 1;
                            break;
                        case 2:
                            Assert.Equal(state == 0, work.CancelBeforeStart());
                            if (state == 0) state = 2;
                            break;
                        default:
                            work.Complete();
                            if (state == 1) state = 2;
                            break;
                    }
                    Assert.Equal(producerReturned && state == 2, fence.IsCompleted);
                }
            }, iter: 400);
    }
}
