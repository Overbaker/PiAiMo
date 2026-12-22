// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 插件入口，负责生命周期与 AiMoBridge 解析加载。
// 评价: 入口精简，AssemblyResolve 逻辑清晰。
// 建议: 可加入加载失败日志，便于定位部署问题。
using Rhino.PlugIns;
using System;
using System.IO;
using System.Reflection;
using AiMo.Rhino.Pipeline;

namespace AiMoCore
{
    ///<summary>
    /// <para>Every RhinoCommon .rhp assembly must have one and only one PlugIn-derived
    /// class. DO NOT create instances of this class yourself. It is the
    /// responsibility of Rhino to create an CurrentScriptInstance of this class.</para>
    /// <para>To complete plug-in information, please also see all PlugInDescription
    /// attributes in AssemblyInfo.cs (you might need to click "Project" ->
    /// "Show All Files" to see it in the "Solution Explorer" window).</para>
    ///</summary>
    public class AiMoPlugin : PlugIn
    {
        public AiMoPlugin()
        {
            Instance = this;
            AppDomain.CurrentDomain.AssemblyResolve += CurrentDomain_AssemblyResolve;
            // 先登记能力，再起会话宿主：登记只是放一个惰性委托，廉价且不会失败；
            // 而先起端点、后登记会留出一个「端点可达但汇总点里没有本插件」的窗口。
            AiMo.Rhino.Operations.RhinoOperations.RegisterCapabilities();
            SessionHost.Instance.EnsureStarted();
        }

        /// <summary>
        /// 从 `lib\` 解析 AiMo 自己的共享程序集。
        ///
        /// **按前缀而不是按单个名字**：先前只特判 `AiMoBridge`，于是共享层每拆出一个新程序集
        /// （`AiMo.Core` / `AiMo.Operations` / `AiMo.Canvas` / `AiMo.Host.Runtime` …）
        /// 都会在装载期找不到 —— 而症状不是编译失败，是 `.rhp` 加载时抛 `FileNotFoundException`
        /// （rhp 的导出类型在签名里引用了这些程序集），看起来像"插件坏了"而不是"少了一条解析规则"。
        ///
        /// 只认 `AiMo` 前缀：不接管第三方程序集的解析，避免把别人的加载失败也吞进来。
        /// </summary>
        private Assembly CurrentDomain_AssemblyResolve(object sender, ResolveEventArgs args)
        {
            string simpleName = args.Name.Split(',')[0].Trim();
            if (!simpleName.StartsWith("AiMo", StringComparison.OrdinalIgnoreCase))
            {
                return null;
            }

            DirectoryInfo rhpDirectory = new FileInfo(typeof(AiMoPlugin).Assembly.Location).Directory;
            if (rhpDirectory == null)
            {
                return null;
            }

            string path = Path.Combine(rhpDirectory.FullName, "lib", simpleName + ".dll");
            return File.Exists(path) ? Assembly.LoadFrom(path) : null;
        }
        protected override LoadReturnCode OnLoad(ref string errorMessage)
        {
            // Rhino constructs this PlugIn and calls OnLoad (also confirmed by the real-machine 1409 report).
            AiMo.Common.Capture.CaptureDiagnostics.Write(AiMo.Common.Capture.CaptureLogEvent.PluginOnLoad);
            AiMo.Rhino.Main.CaptureHotkey.Start();
            return LoadReturnCode.Success;
        }
        public override PlugInLoadTime LoadTime => PlugInLoadTime.AtStartup;
        ///<summary>Gets the only CurrentScriptInstance of the AiMoPlugin plug-in.</summary>
        public static AiMoPlugin Instance { get; private set; }

        // You can override methods here to change the plug-in behavior on
        // loading and shut down, add options pages to the Rhino _Option command
        // and maintain plug-in wide options in a document.
    }
}

// Visual Installer 说明
// https://learn.microsoft.com/zh-cn/windows/win32/msi/s-gly


