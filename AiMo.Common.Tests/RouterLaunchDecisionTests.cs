// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Router;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// router 启动判定的属性测试。
    ///
    /// 观测空间小到可以**穷举**（2^5 × 3 种启动前探测 × 5 个退出码 = 960 组），所以不用随机生成 ——
    /// 穷举既覆盖完全又不会偶发失败。随机采样在这种规模上只会更弱。
    ///
    /// 每条属性都写成「不存在反例」的形状，因此都能被真正证伪：
    /// 把 <see cref="RouterLaunchDecision.Decide"/> 里任何一条分支改错，至少有一条会红。
    /// </summary>
    public class RouterLaunchDecisionTests
    {
        static readonly int?[] ExitCodes = { null, 0, 1, 2, -1 };
        static readonly bool?[] PriorProbes = { null, false, true };

        static IEnumerable<RouterLaunchObservations> AllObservations()
        {
            bool[] bools = { false, true };
            foreach (bool exeMissing in bools)
            foreach (bool? pipeBefore in PriorProbes)
            foreach (bool childStarted in bools)
            foreach (bool pipeNow in bools)
            foreach (bool startFailed in bools)
            foreach (bool eof in bools)
            foreach (bool timedOut in bools)
            foreach (int? code in ExitCodes)
            {
                yield return new RouterLaunchObservations
                {
                    ExeMissing = exeMissing,
                    PipeExistedBeforeStart = pipeBefore,
                    ChildStarted = childStarted,
                    PipeExists = pipeNow,
                    StartFailed = startFailed,
                    StreamsAtEof = eof,
                    TimedOut = timedOut,
                    ExitCode = code,
                };
            }
        }

        static bool IsListening(RouterLaunchState state) =>
            state == RouterLaunchState.ListeningOwned || state == RouterLaunchState.ListeningForeign;

        /// <summary>P1 全函数性：任意观测组合都返回一个结论，从不抛异常。</summary>
        [Fact]
        public void P1_DecideIsTotal()
        {
            foreach (RouterLaunchObservations observations in AllObservations())
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                Assert.True(Enum.IsDefined(typeof(RouterLaunchState), verdict.State));
                Assert.True(Enum.IsDefined(typeof(RouterLaunchFailure), verdict.Failure));
            }
        }

        /// <summary>P2 确定性：同一观测组合重复判定恒得同一结论。</summary>
        [Fact]
        public void P2_DecideIsDeterministic()
        {
            foreach (RouterLaunchObservations observations in AllObservations())
            {
                RouterLaunchVerdict first = RouterLaunchDecision.Decide(in observations);
                for (int i = 0; i < 4; i++)
                {
                    Assert.Equal(first, RouterLaunchDecision.Decide(in observations));
                }
            }
        }

        /// <summary>
        /// P3 归因与状态一致：失败归因非 None 当且仅当状态是 Failed。
        /// 否则「成功但带着一个失败原因」这种自相矛盾的结论会流到 UI 上。
        /// </summary>
        [Fact]
        public void P3_FailureReasonAccompaniesExactlyTheFailedState()
        {
            foreach (RouterLaunchObservations observations in AllObservations())
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                Assert.Equal(
                    verdict.State == RouterLaunchState.Failed,
                    verdict.Failure != RouterLaunchFailure.None);
            }
        }

        /// <summary>
        /// P4 管道不存在即否定健康。
        ///
        /// 这是整套判据的安全侧：失聪、崩溃、还没起来，共同的可观测特征就是管道不在。
        /// 只要这条成立，「绿灯但调用全超时」就不可能出现。
        /// </summary>
        [Fact]
        public void P4_NoPipeMeansNeverListening()
        {
            foreach (RouterLaunchObservations observations in AllObservations().Where(o => !o.PipeExists))
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                Assert.False(IsListening(verdict.State));
            }
        }

        /// <summary>
        /// P5 启动前已有管道则永远不是自有。
        ///
        /// 归属的全部依据就是这一条。它一旦被破坏，监督者会去 kill 一个不属于它的 router。
        /// </summary>
        [Fact]
        public void P5_PreexistingPipeIsNeverOwned()
        {
            foreach (RouterLaunchObservations observations in AllObservations()
                .Where(o => o.PipeExistedBeforeStart == true))
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                Assert.NotEqual(RouterLaunchState.ListeningOwned, verdict.State);
            }
        }

        /// <summary>
        /// P6 失聪蕴含「活着 + 没有管道」。已退出的进程不叫失聪，叫没了；
        /// 而有管道就是在服务，谈不上聋。
        /// </summary>
        [Fact]
        public void P6_DeafImpliesAlive()
        {
            foreach (RouterLaunchObservations observations in AllObservations())
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                if (verdict.State != RouterLaunchState.Deaf) continue;
                Assert.False(observations.Exited);
                Assert.False(observations.PipeExists);
                Assert.True(observations.TimedOut);
            }
        }

        /// <summary>
        /// P7 已退出且无服务时，非零退出码必须成为失败。
        ///
        /// 限定「无服务」是必要的：若此刻管道仍在（并发竞争落败），
        /// 我们自己那个子进程怎么退出的已经不重要 —— 服务可用，只是不归我们。
        /// </summary>
        [Fact]
        public void P7_NonZeroExitWithoutServiceIsFailure()
        {
            IEnumerable<RouterLaunchObservations> subject = AllObservations().Where(o =>
                o.PipeExistedBeforeStart == false && !o.ExeMissing && !o.StartFailed && !o.PipeExists
                && o.StreamsAtEof && o.ExitCode is int code && code != 0);

            foreach (RouterLaunchObservations observations in subject)
            {
                RouterLaunchVerdict verdict = RouterLaunchDecision.Decide(in observations);
                Assert.Equal(RouterLaunchState.Failed, verdict.State);
                Assert.Equal(
                    observations.ExitCode == RouterLaunchDecision.ExitUnusable
                        ? RouterLaunchFailure.NotWindows
                        : RouterLaunchFailure.ExitedWithCode,
                    verdict.Failure);
            }
        }

        /// <summary>
        /// P8 活着、没管道、已过截止 ⇒ 失聪。
        ///
        /// 这条是绕开「打印早于监听」那个缺陷的支点：只要管道在截止前没出现，
        /// 就不算就绪 —— 无论 router 打印了什么、进程活得多好。
        /// 「一直没起来」与「起来过又聋了」合并成同一状态，因为用户的动作相同：杀掉再起。
        /// </summary>
        [Fact]
        public void P8_AliveWithoutAPipePastTheDeadlineIsDeaf()
        {
            IEnumerable<RouterLaunchObservations> subject = AllObservations().Where(o =>
                o.PipeExistedBeforeStart == false && !o.ExeMissing && !o.StartFailed
                && !o.Exited && !o.PipeExists && o.TimedOut);

            foreach (RouterLaunchObservations observations in subject)
            {
                Assert.Equal(RouterLaunchState.Deaf, RouterLaunchDecision.Decide(in observations).State);
            }
        }

        /// <summary>
        /// P19 起进程失败与 exe 不存在必须分开归因。
        /// 合并会让用户去找一个其实就在那里的文件。
        /// </summary>
        [Fact]
        public void P19_AFailedStartIsNotAMissingExe()
        {
            IEnumerable<RouterLaunchObservations> subject = AllObservations().Where(o =>
                o.PipeExistedBeforeStart == false && !o.ExeMissing && o.StartFailed && !o.PipeExists);

            foreach (RouterLaunchObservations observations in subject)
            {
                Assert.Equal(
                    RouterLaunchFailure.StartFailed,
                    RouterLaunchDecision.Decide(in observations).Failure);
            }
        }

        /// <summary>
        /// P15 没做过启动前探测就不得宣称自有。
        ///
        /// 这条钉的是一个**默认值陷阱**：如果这个字段是 bool 而不是 bool?，
        /// 「从未探测」会退化成默认的 false，也就是「探测过且不存在」——
        /// 于是薄壳一旦漏掉那次探测，判定就会认领一个别人的 router，然后去 kill 它。
        /// </summary>
        [Fact]
        public void P15_WithoutAPriorProbeOwnershipIsNeverClaimed()
        {
            foreach (RouterLaunchObservations observations in AllObservations()
                .Where(o => o.PipeExistedBeforeStart == null))
            {
                Assert.NotEqual(RouterLaunchState.ListeningOwned, RouterLaunchDecision.Decide(in observations).State);
            }
        }

        /// <summary>P16 没起过子进程就不可能自有。</summary>
        [Fact]
        public void P16_WithoutAChildOwnershipIsNeverClaimed()
        {
            foreach (RouterLaunchObservations observations in AllObservations().Where(o => !o.ChildStarted))
            {
                Assert.NotEqual(RouterLaunchState.ListeningOwned, RouterLaunchDecision.Decide(in observations).State);
            }
        }

        /// <summary>
        /// P17 已有别人在服务时，exe 缺失不该盖住「可用」这件事。
        /// 用户要的是能不能用，不是一个说「我起不来」的红灯 —— 何况根本不需要我们起。
        /// </summary>
        [Fact]
        public void P17_AnAvailableServiceOutranksAMissingExe()
        {
            foreach (RouterLaunchObservations observations in AllObservations()
                .Where(o => o.ExeMissing && !o.ChildStarted && o.PipeExists))
            {
                Assert.Equal(
                    RouterLaunchState.ListeningForeign,
                    RouterLaunchDecision.Decide(in observations).State);
            }
        }

        /// <summary>
        /// P18 结论无法被构造成非法组合：<see cref="RouterLaunchVerdict"/> 只能经工厂产生，
        /// 「成功却带失败归因」与「失败却没归因」都不可表达。
        /// </summary>
        [Fact]
        public void P18_IllegalVerdictsCannotBeConstructed()
        {
            Assert.Throws<ArgumentException>(() => RouterLaunchVerdict.Of(RouterLaunchState.Failed));
            Assert.Throws<ArgumentException>(() => RouterLaunchVerdict.Failed(RouterLaunchFailure.None));
        }

        /// <summary>
        /// P9 判定不看诊断文本 —— 由类型层面保证：观测量里一个字符串字段都没有。
        ///
        /// 退役前的实现正是靠匹配 "remote link online" 判断连通性的，
        /// 那些文本随远程承载一起被删之后，判据静默失效：灯永远不亮，代码看着没问题。
        /// 这条断言让同样的错误不可能再被写进来。
        /// </summary>
        [Fact]
        public void P9_ObservationsCarryNoDiagnosticText()
        {
            Assert.Empty(typeof(RouterLaunchObservations)
                .GetProperties()
                .Where(property => property.PropertyType == typeof(string)));
        }
    }
}
