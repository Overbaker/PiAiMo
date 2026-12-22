// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using CsCheck;
using Xunit;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 程序集快照槽的不变量(task 8.2)。要害是那条真实竞态:装配加载在 pipe 线程、命令回调在 UI 线程读 ——
    /// 旧写法「先 Dispose 再赋值」能把一个正在跑 Main 的交互重跑脚下的程序集抽走。
    /// 槽位的职责只有两条:读者拿到的快照**不会被换掉**;换出的旧值**恰好交还一次**给调用方去释放。
    /// </summary>
    public class DisposableSlotTests
    {
        sealed class Payload : IDisposable
        {
            int disposals;
            public int Disposals => Volatile.Read(ref disposals);
            public void Dispose() => Interlocked.Increment(ref disposals);
        }

        [Fact]
        public void EmptySlot_HasNoSnapshot_AndYieldsNothingToDispose()
        {
            var slot = new DisposableSlot<Payload>();
            Assert.Null(slot.Current);
            Assert.Null(slot.Replace(null));
        }

        [Fact]
        public void ASnapshotTakenBeforeAReplace_IsNeverSwappedUnderTheReader()
        {
            // 这正是被修掉的 bug:读者取过快照后,发布方再怎么换,它手里的对象都必须不变。
            var slot = new DisposableSlot<Payload>();
            var first = new Payload();
            slot.Replace(first);

            Payload snapshot = slot.Current;
            slot.Replace(new Payload());

            Assert.Same(first, snapshot);
            Assert.Equal(0, snapshot.Disposals); // 释放由调用方决定时机,槽位绝不越权代劳
        }

        [Fact]
        public void EveryReplace_HandsBackExactlyTheDisplacedValue()
        {
            Gen.Int[1, 8].Sample(count =>
            {
                var slot = new DisposableSlot<Payload>();
                var published = Enumerable.Range(0, count).Select(_ => new Payload()).ToArray();

                Payload displaced = null;
                for (int i = 0; i < count; i++)
                {
                    Payload previous = slot.Replace(published[i]);
                    // 第 i 次换入,换出的必须恰是第 i-1 次换入的那个。
                    if (previous != (i == 0 ? null : published[i - 1]))
                    {
                        return false;
                    }
                    displaced = previous;
                }
                displaced?.Dispose();
                return ReferenceEquals(slot.Current, published[count - 1]);
            }, iter: 200);
        }

        [Fact]
        public void ReplacingWithTheSameInstance_YieldsNothingToDispose()
        {
            // 否则「重复发布同一份程序集」会把还在用的那个释放掉。
            var slot = new DisposableSlot<Payload>();
            var only = new Payload();
            slot.Replace(only);

            Assert.Null(slot.Replace(only));
            Assert.Same(only, slot.Current);
            Assert.Equal(0, only.Disposals);
        }

        [Fact]
        public void ClearingTwice_DisposesTheValueExactlyOnce()
        {
            var slot = new DisposableSlot<Payload>();
            var payload = new Payload();
            slot.Replace(payload);

            slot.Replace(null)?.Dispose();
            slot.Replace(null)?.Dispose();

            Assert.Null(slot.Current);
            Assert.Equal(1, payload.Disposals);
        }

        [Fact]
        public async Task ConcurrentReplaces_HandBackEveryDisplacedValueExactlyOnce()
        {
            // 即使发布方并发(生产上不会,但槽位不该靠这个假设),也不能漏交或重复交出同一个旧值,
            // 否则调用方要么泄漏一份程序集、要么把同一份释放两次。
            var slot = new DisposableSlot<Payload>();
            var published = Enumerable.Range(0, 32).Select(_ => new Payload()).ToArray();

            Payload[] displaced = await Task.WhenAll(
                published.Select(p => Task.Run(() => slot.Replace(p))));

            Payload[] handedBack = displaced.Where(p => p != null).ToArray();
            Assert.Equal(handedBack.Length, handedBack.Distinct().Count());
            // 32 次换入恰有 31 次换出旧值(第一次换出 null),留在槽里的那个不该被交出去。
            Assert.Equal(31, handedBack.Length);
            Assert.DoesNotContain(slot.Current, handedBack);
        }
    }
}
