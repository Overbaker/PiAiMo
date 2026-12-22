// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Core.Pipeline;
// 文件概述: Rhino 端会话管道服务端(v2 JSON 帧)。握手 / 执行 / 截图三个动词,一行一帧。
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Common.Abstractions;
using AiMo.Rhino.Main;
using System;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Threading;

namespace AiMo.Rhino.Pipeline
{
    class PipeServer : SessionPipeServerBase
    {
        PipePrinter Printer { get; }

        readonly SessionHost host;
        readonly RhinoBridgeInfo bridgeInfo;

        /// <summary>本会话在创建时捕获的目标文档;执行请求必须与它一致,否则以 TargetChanged 拒绝。</summary>
        readonly SkillRunTargetInfo sessionTarget;
        readonly TargetScope sessionScope;

        bool inRunningCommandFromAimo;

        /// <summary>
        /// 本连接的客户端在握手里声明了 <c>ObservedEffects</c>。未声明(旧 Router)时报告不带观测副作用 ——
        /// 旧 Router 以 ControlJson 拒绝未映射字段,带上它们会让一次**成功的写入**整份报告被拒。
        /// </summary>
        volatile bool peerAcceptsObservedEffects;

        public event Action<PipeServer> Disconnected;

        public PipeServer(SessionHost host, RhinoBridgeInfo bridgeInfo, SkillRunTargetInfo sessionTarget,
            TargetScope sessionScope)
            : base("AimoPipe_", "session pipe")
        {
            Printer = new PipePrinter(this);
            this.host = host;
            this.bridgeInfo = bridgeInfo;
            this.sessionTarget = sessionTarget.WithGeneration(sessionTarget.TargetGeneration);
            this.sessionScope = sessionScope;
        }
        protected override void OnDisconnected() => Disconnected?.Invoke(this);

        protected override void DisposeCore() => Printer?.Dispose();

        protected override void Handle(ExecutionPipeMessage message)
        {
            switch (message.Kind)
            {
                case ExecutionPipeMessageKind.Handshake:
                    peerAcceptsObservedEffects = ExecutionPipeProtocol.OffersFeature(message, ExecutionPipeProtocol.ObservedEffectsFeature);
                    // 核心 BCL 与运行时代次由**宿主**上报:Router 是进程外的 .NET 8,
                    // 拿它自己的引用集给 net48 宿主编译 = 编译全绿、装载才炸。
                    SendOneLine(ExecutionPipeProtocol.HostInfo(
                        bridgeInfo.CurrentRhinoVersion, bridgeInfo.RhinoAssemblyLocations, sessionTarget,
                        AiMo.Core.Hosting.HostRuntimeProbe.CoreAssemblyPaths(),
                        AiMo.Core.Hosting.HostRuntimeProbe.Current));
                    break;

                case ExecutionPipeMessageKind.Execute:
                    // 必须恰好回一个 Report 帧。异常逃出去就等于让客户端等一个永不到来的帧,
                    // 而它连接的会话早已被 catch 关掉 —— 于是表现为「整条链路挂住」而不是「一次失败」。
                    inRunningCommandFromAimo = true;
                    try
                    {
                        SendOneLine(ExecutionPipeProtocol.Report(ExecuteGuarded(message.Request)));
                    }
                    finally
                    {
                        inRunningCommandFromAimo = false;
                    }
                    break;

                case ExecutionPipeMessageKind.ScreenShot:
                    SendOneLine(ExecutionPipeProtocol.ScreenShotResult(CaptureScreenShot(message.Width, message.Height)));
                    break;
            }
        }

        ExecutionReport ExecuteGuarded(ExecutionRequest request) =>
            HostExecutionBoundary.Execute(request, host.RegisterCancellation, Execute);

        ExecutionReport Execute(ExecutionRequest request, ExecutionCancellationScope cancellation)
        {
            if (request == null || request.Target == null)
            {
                return ExecutionReport.Fault(request?.RunId ?? Guid.Empty, ExecutionStatus.Failed,
                    SkillErrorCodes.InvalidRequest, "Execute frame carries no request target.");
            }
            // 目标由会话在创建时捕获并经握手回传;请求必须原样带回。不一致就是漂移,拒绝执行,不改选文档。
            if (!SessionTargetPolicy.TryNormalize(TargetKind.Rhino, sessionScope, sessionTarget,
                request, out SkillRunTargetSelector normalized, out string detail))
            {
                return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetChanged,
                    detail);
            }
            request.Target = normalized;
            ExecutionReport report = host.EnqueueSkillRunAsync(request, Printer, cancellation.Token)
                .GetAwaiter().GetResult();
            Printer.SendRest();
            report.TargetInfo = sessionTarget.WithGeneration(report.TargetInfo?.TargetGeneration ?? 0);
            report.Effects = EffectSet.ForPeer(report.Effects, peerAcceptsObservedEffects);
            return report;
        }

        public void SendDebugText(string text)
        {
            if (inRunningCommandFromAimo)
            {
                SendOneLine(ExecutionPipeProtocol.Print(text));
            }
        }

        const int MaxScreenShotEdge = 4096;

        string CaptureScreenShot(int width, int height)
        {
            // 尺寸设上限并释放 Bitmap:反复请求大尺寸截图会持续泄漏 GDI 原生资源,把宿主拖垮。
            int w = Math.Min(Math.Max(width, 1), MaxScreenShotEdge);
            int h = Math.Min(Math.Max(height, 1), MaxScreenShotEdge);
            try
            {
                using (Bitmap bitmap = bridgeInfo.GetScreenShot(new Size(w, h)))
                using (var stream = new MemoryStream())
                {
                    if (bitmap == null)
                    {
                        return "";
                    }
                    bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Jpeg);
                    return Convert.ToBase64String(stream.ToArray());
                }
            }
            catch
            {
                return "";
            }
        }
    }
}
