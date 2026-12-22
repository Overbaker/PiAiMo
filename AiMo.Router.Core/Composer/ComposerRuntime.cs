// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core.Sequence;

namespace AiMo.Router.Core.Composer
{
    /// <summary>
    /// composer 的两个动词。
    ///
    /// 与从前的关键差别:每一步都经**注入的那条执行路径**跑,而不是自己 <c>new</c> 一个应用服务。
    /// 自建服务意味着 composer 有自己的一套编译器、自己的一份缓存、自己的产物归属 ——
    /// 于是 router 的回收器看不见 composer 的产物,而 composer 的目标锁也不受 router 的并发上限约束。
    /// </summary>
    public sealed class ComposerRuntime
    {
        readonly Func<SkillRunRequest, CancellationToken, Task<ExecutionReport>> execute;

        public ComposerRuntime(Func<SkillRunRequest, CancellationToken, Task<ExecutionReport>> execute)
        {
            this.execute = execute ?? throw new ArgumentNullException(nameof(execute));
        }

        public async Task<ComposerResult> RunAsync(ComposerCommand command, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(command);

            try
            {
                ComponentSpec spec = ComponentSpec.FromJson(command.Spec);
                return command.Action switch
                {
                    ComposerAction.ComponentScaffold => Scaffold(command, spec),
                    ComposerAction.ComponentApply => await ApplyAsync(command, spec, cancellationToken).ConfigureAwait(false),
                    _ => ComposerResult.Failed(SkillErrorCodes.InvalidRequest, $"Unknown composer action '{command.Action}'."),
                };
            }
            catch (SequenceFailure failure)
            {
                return ComposerResult.Failed(failure.Code, failure.Message);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                return ComposerResult.Failed(SkillErrorCodes.InvalidRequest, ex.Message);
            }
        }

        /// <summary>纯离线:从 spec 生成组件脚本,不接触 Grasshopper。</summary>
        static ComposerResult Scaffold(ComposerCommand command, ComponentSpec spec)
        {
            string code = GhScriptGenerator.Component(spec);
            string outputPath = WriteIfRequested(command.OutputPath, code);
            return new ComposerResult
            {
                Ok = true,
                DisplayLabel = spec.DisplayLabel,
                OutputPath = outputPath,
                Code = outputPath.Length == 0 ? code : "",
            };
        }

        /// <summary>
        /// 三步 apply:装脚本 → 接线 → 还原脚本。三步共用同一目标锁,任何一步漂移即中止。
        /// 中间那步是一次性连线脚本,所以第三步必须把组件脚本装回去,否则组件上留下的是连线代码。
        /// </summary>
        async Task<ComposerResult> ApplyAsync(
            ComposerCommand command, ComponentSpec spec, CancellationToken cancellationToken)
        {
            spec.ValidateForApply();

            string code = GhScriptGenerator.Component(spec);
            string outputPath = WriteIfRequested(command.OutputPath, code);

            var targetLock = new SequenceTargetLock();
            ExecutionReport report = await StepAsync(
                command, targetLock, code, spec.DisplayLabel, spec.Summary, cancellationToken).ConfigureAwait(false);

            ExecutionReport? wireReport = null;
            if (spec.Wires.Length > 0)
            {
                try
                {
                    wireReport = await StepAsync(
                        command, targetLock, GhScriptGenerator.WireApply(spec),
                        $"{spec.DisplayLabel} wire apply",
                        $"Apply declared Grasshopper wires for {spec.DisplayLabel}.",
                        cancellationToken).ConfigureAwait(false);
                }
                finally
                {
                    // 连线脚本是一次性的。它一旦装上去,无论接线成功与否都必须换回组件脚本 ——
                    // 否则一次失败会把用户的组件永久留在"连线脚本"状态。
                    report = await StepAsync(
                        command, targetLock, code, spec.DisplayLabel, spec.Summary, CancellationToken.None)
                        .ConfigureAwait(false);
                }
            }

            return new ComposerResult
            {
                Ok = true,
                DisplayLabel = spec.DisplayLabel,
                OutputPath = outputPath,
                Code = outputPath.Length == 0 ? code : "",
                Report = report,
                WireApplyReport = wireReport,
                Target = targetLock.Target,
            };
        }

        async Task<ExecutionReport> StepAsync(
            ComposerCommand command,
            SequenceTargetLock targetLock,
            string code,
            string description,
            string question,
            CancellationToken cancellationToken)
        {
            var request = new SkillRunRequest
            {
                RunId = Guid.NewGuid(),
                // composer 的每一步都必须落在**同一个** GH 实例上:分步之间换进程,
                // 后一步会去改一个前一步根本没碰过的画布。
                HostInstanceId = command.HostInstanceId,
                // 每一步都自己建会话,所以身份必须逐步带下去 —— 漏掉这里,
                // 整条 ComponentApply 会在 ValidateRequest 处被判 InvalidRequest。
                AgentId = command.AgentId,
                ConversationId = command.ConversationId,
                Kind = ExecutionKind.GhCode,
                FullCode = code,
                Target = TargetForNextStep(command, targetLock),
                DeadlineUtc = command.DeadlineUtc,
                Author = "aimo-gh-composer",
                Description = description,
                Question = question,
                LangInCN = command.LangInCN,
            };

            ExecutionReport report = await execute(request, cancellationToken).ConfigureAwait(false);
            if (!report.Success)
            {
                throw new ComposerFailure(report.ErrorCode, Describe(report));
            }
            targetLock.Observe(report);
            return report;
        }

        static SkillRunTargetSelector TargetForNextStep(ComposerCommand command, SequenceTargetLock targetLock)
        {
            SkillRunTargetInfo? locked = targetLock.Target;
            if (locked == null)
            {
                return command.Target;
            }
            // 锁定之后不再用调用方给的选择条件:多步 apply 必须打在同一个组件上。
            return new SkillRunTargetSelector
            {
                Kind = TargetKind.Grasshopper,
                InstanceId = locked.InstanceId,
                DocumentId = locked.DocumentId,
            };
        }

        static string WriteIfRequested(string requested, string code)
        {
            if (string.IsNullOrWhiteSpace(requested)) return "";

            string path = Path.GetFullPath(requested);
            string? directory = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            File.WriteAllText(path, code);
            return path;
        }

        static string Describe(ExecutionReport report)
        {
            var parts = new List<string>();
            if (!string.IsNullOrEmpty(report.ErrorDetail)) parts.Add(report.ErrorDetail);
            parts.AddRange(report.CompileDiagnostics);
            if (report.Prints.Length > 0) parts.Add(string.Join(Environment.NewLine, report.Prints));
            return string.Join(Environment.NewLine, parts);
        }
    }
}
