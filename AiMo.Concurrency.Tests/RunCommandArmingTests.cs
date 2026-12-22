// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using CsCheck;
using Xunit;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 命令回调武装闩的不变量(task 8.1b)。要害不是"能认领",而是**认领不到的那些情况必须认领不到**:
    /// 未武装、文档不符、已被认领过 —— 每一条放行都意味着一次在错误文档上执行、并把结果回填进别人的 run。
    /// </summary>
    public class RunCommandArmingTests
    {
        [Fact]
        public void Unarmed_ClaimsNothing()
        {
            var arming = new RunCommandArming();
            Assert.False(arming.IsArmed);

            // 0 必须显式断言,不能指望随机采样撞上:去掉 TryClaim 里的 0 短路后,
            // `CompareExchange(ref 0, 0, 0)` 会返回 0 == comparand → **未武装的闩会把认领批给"文档未知"**。
            // 这是本类唯一一处「看起来对、其实反了」的边界。
            Assert.False(arming.TryClaim(0));

            Gen.UInt.Sample(serialNumber => !arming.TryClaim(serialNumber), iter: 300);
        }

        [Fact]
        public void ArmedLatch_StillRefusesAnUnknownDocument()
        {
            // 同一个 0 边界在**武装态**下也必须关着:文档未知就是无从校验,不能放行。
            var arming = new RunCommandArming();
            arming.Arm(3);
            Assert.False(arming.TryClaim(0));
            Assert.True(arming.IsArmed, "A rejected unknown document must not consume the window.");
        }

        [Fact]
        public void Arming_WithoutADocument_IsRejected()
        {
            // 序号 0 会被存成"未武装",于是谁都进不来 —— 与武装意图相反,必须当场炸而不是静默失效。
            var arming = new RunCommandArming();
            Assert.Throws<ArgumentOutOfRangeException>(() => arming.Arm(0));
            Assert.False(arming.IsArmed);
        }

        [Fact]
        public void OnlyTheArmedDocument_CanClaim()
        {
            (
                from armed in Gen.UInt[1, uint.MaxValue]
                from callback in Gen.UInt
                select (armed, callback)
            ).Sample(input =>
            {
                var arming = new RunCommandArming();
                arming.Arm(input.armed);

                bool claimed = arming.TryClaim(input.callback);
                // 认领成功 ⇔ 回调文档正是被武装的那一个。任何"差不多"都不算。
                return claimed == (input.callback == input.armed);
            }, iter: 500);
        }

        [Fact]
        public void ClaimHappensExactlyOnce()
        {
            // 第二次认领必须失败:否则一次迟到回调就能在已完成的 run 上再跑一遍、二次回填。
            Gen.UInt[1, uint.MaxValue].Sample(serialNumber =>
            {
                var arming = new RunCommandArming();
                arming.Arm(serialNumber);
                return arming.TryClaim(serialNumber)
                    && !arming.TryClaim(serialNumber)
                    && !arming.IsArmed;
            }, iter: 300);
        }

        [Fact]
        public void Disarm_ClosesTheWindow()
        {
            // 命令返回后窗口必须关上:此后的回调只能是交互重跑,不得再被当成本 run 的执行。
            Gen.UInt[1, uint.MaxValue].Sample(serialNumber =>
            {
                var arming = new RunCommandArming();
                arming.Arm(serialNumber);
                arming.Disarm();
                return !arming.IsArmed && !arming.TryClaim(serialNumber);
            }, iter: 300);
        }

        [Fact]
        public void Disarm_IsIdempotent()
        {
            // 关窗走 finally,认领成功时窗口已经关了 —— 重复 Disarm 必须无害。
            var arming = new RunCommandArming();
            arming.Arm(7);
            Assert.True(arming.TryClaim(7));
            arming.Disarm();
            arming.Disarm();
            Assert.False(arming.IsArmed);
        }

        [Fact]
        public async Task ConcurrentClaims_ProduceExactlyOneWinner()
        {
            // 命令回调与 LinkSelect 后台线程可以同时撞上同一个窗口,只能有一个赢家。
            const uint targetSerialNumber = 99;
            var arming = new RunCommandArming();
            arming.Arm(targetSerialNumber);

            bool[] outcomes = await Task.WhenAll(
                Enumerable.Range(0, 64).Select(_ => Task.Run(() => arming.TryClaim(targetSerialNumber))));

            Assert.Single(outcomes.Where(won => won));
        }

        [Fact]
        public async Task ConcurrentClaims_FromTheWrongDocument_NeverWin()
        {
            // 抢跑者拿的是别的文档 —— 无论多少次、多快,都不该有一次得手。
            const uint armedSerialNumber = 5;
            const uint intruderSerialNumber = 6;
            var arming = new RunCommandArming();
            arming.Arm(armedSerialNumber);

            bool[] outcomes = await Task.WhenAll(
                Enumerable.Range(0, 64).Select(_ => Task.Run(() => arming.TryClaim(intruderSerialNumber))));

            Assert.DoesNotContain(true, outcomes);
            Assert.True(arming.IsArmed, "A failed claim must leave the window open for the rightful caller.");
            Assert.True(arming.TryClaim(armedSerialNumber));
        }

        [Fact]
        public void ArmingIsNotShared_AcrossRuns()
        {
            // 每个 run 一个闩:上一个 run 的窗口不该让下一个 run 的回调蒙混过关。
            var previousRun = new RunCommandArming();
            var currentRun = new RunCommandArming();
            previousRun.Arm(11);

            Assert.False(currentRun.TryClaim(11));

            var claimed = new List<bool> { previousRun.TryClaim(11), currentRun.TryClaim(11) };
            Assert.Equal(new List<bool> { true, false }, claimed);
        }
    }
}
