// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Core.Pipeline;
// 文件概述: GH 端会话管道服务端(v2 JSON 帧)。握手 / 执行 / 截图三个动词,一行一帧。
using AiMo.Common.Execution;
using AiMo.Common.Grasshopper;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Grasshopper.Connector;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Threading;

namespace AiMo.Grasshopper.Pipeline
{
    class PipeServer : SessionPipeServerBase
    {
        /// <summary>可为 null:Host / GhDocument 范围的会话不绑组件(task 7.4)。</summary>
        readonly ScriptRunner runner;
        readonly GrasshopperBridgeInfo bridgeInfo;

        /// <summary>
        /// 会话分配那一刻捕获的目标。握手回传它而不是 <c>runner.CurrentTarget</c> ——
        /// 后者是可变的,组件若在分配与握手之间被移动/重挂,客户端会静默接受一个不同的目标。
        /// </summary>
        readonly SkillRunTargetInfo sessionTarget;
        readonly TargetScope sessionScope;

        readonly object sendLock = new object();

        public event Action<PipeServer> Disconnected;


        public PipeServer(ScriptRunner runner)
            : this(runner, runner.CurrentTarget, TargetScope.GhComponent)
        {
        }

        public PipeServer(ScriptRunner runner, SkillRunTargetInfo sessionTarget, TargetScope sessionScope)
            : base("AimoPipe_GH_", "GH session pipe")
        {
            this.runner = runner;
            this.sessionTarget = sessionTarget.WithGeneration(sessionTarget.TargetGeneration);
            this.sessionScope = sessionScope;
            bridgeInfo = new GrasshopperBridgeInfo();
        }
        public void OpenNewAiMoWindow(string aimoEditorExePath)
        {
            // 编辑器只对代码 lane 有意义 —— 无组件会话没有脚本可编辑。
            if (runner == null)
            {
                throw new InvalidOperationException("This session has no AiMoGH component; there is no script to edit.");
            }
            runner.PublishScriptForEditor(CurrentServerName);
            StartServer();

            try
            {
                // Process.Start 失败是**抛**不是返回 null(旧的 null 判断从来不会命中)。
                // 这里在 GH 组件双击的调用链上,异常逃出去就是抛穿 GH 的菜单处理 ——
                // 与 Rhino 侧 AimoStartExternal 是同一个失败形状,两边要对称兜住。
                Process.Start(aimoEditorExePath, CurrentServerName);
            }
            catch (Exception ex)
            {
                // 刚起的管道还没人连,直接拆掉,别等一分钟看门狗。
                Dispose();
                global::Rhino.RhinoApp.WriteLine("AiMo: cannot start the AiMo editor process. " + ex.Message);
            }
        }
        protected override void OnDisconnected() => Disconnected?.Invoke(this);

        /// <summary>
        /// 会话结束即删掉本次的脚本交接包。
        ///
        /// 每次双击电池都用一个新 GUID 管道名,交接包随之一份一份堆在 Debug\GH\ 下,**从来没人清**
        /// (PathManager 的例行清理历来只扫 Debug\ 与 Debug\CompileCaches\ 两层)。
        /// 编辑器只在启动时读一次这个文件,会话已结束就再无人需要它。
        /// 基类的 Serve() 在 finally 里恰好 Dispose 一次,启动编辑器失败那条路径也走同一个 Dispose,
        /// 故这里是唯一且必达的收尾点。删不掉只打日志 —— 清缓存失败不该影响宿主。
        /// </summary>
        protected override void DisposeCore()
        {
            try
            {
                string handoff = GhScriptPackageIO.GetFileNameFromPipeName(CurrentServerName);
                if (File.Exists(handoff))
                {
                    File.Delete(handoff);
                }
            }
            catch (Exception ex)
            {
                global::Rhino.RhinoApp.WriteLine(
                    "AiMo: could not remove the script handoff file for this session. " + ex.Message);
            }
        }

        protected override void Handle(ExecutionPipeMessage message)
        {
            switch (message.Kind)
            {
                case ExecutionPipeMessageKind.Handshake:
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
                    SendOneLine(ExecutionPipeProtocol.Report(ExecuteGuarded(message.Request)));
                    break;

                case ExecutionPipeMessageKind.ScreenShot:
                    SendOneLine(ExecutionPipeProtocol.ScreenShotResult(CaptureScreenShot(message.Width, message.Height)));
                    break;
            }
        }

        ExecutionReport ExecuteGuarded(ExecutionRequest request) => HostExecutionBoundary.Execute(
            request, SessionHost.Instance.RegisterCancellation, Execute);

        ExecutionReport Execute(ExecutionRequest request, ExecutionCancellationScope cancellation)
        {
            if (request == null || request.Target == null)
            {
                return ExecutionReport.Fault(request?.RunId ?? Guid.Empty, ExecutionStatus.Failed,
                    SkillErrorCodes.InvalidRequest, "Execute frame carries no request target.");
            }
            // lease 在此按 run 获取、在终态 finally 释放(task 8.7);会话本身不再长期占用目标键。
            ExecutionReport report = SessionHost.Instance.ExecuteRun(
                runner, sessionTarget, sessionScope, request, cancellation.Token);
            foreach (string print in report.Prints)
            {
                SendOneLine(ExecutionPipeProtocol.Print(print));
            }
            return report;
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
