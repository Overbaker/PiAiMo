// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 端桥接信息实现（程序集路径/版本/截图）。
// 评价: NetFramework 与 NetCore 兼容处理完整。
// 建议: 可缓存程序集路径结果，减少重复计算。
using AiMo.Rhino.Pipeline;
using Rhino;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;

namespace AiMo.Rhino.Main
{
    class RhinoBridgeInfo
    {
        public string[] RhinoAssemblyLocations { get; }
        public RhinoBridgeInfo()
        {
            RhinoAssemblyLocations = GetRhinoAssemblyLocations();
        }

        public string CurrentRhinoVersion => RhinoApp.Version.ToString();

        /// <summary>
        /// 获取 Rhino 侧程序集路径集合。
        /// </summary>
        /// <summary>
        /// 获取 Rhino 侧程序集路径集合。
        ///
        /// 🔴 脚本基类的**整条继承链**都必须在内。M2 把 ScriptInstanceBase 合并进 AiMo.Core 之后
        /// 这里仍只报 .rhp 自己,于是每一段用户脚本都以 CS0012 编不过 —— 2026-08-30 由 5.8 真机抓到。
        /// 用继承链而不是硬编码 AiMo.Core:下次基类再搬家时这里自动跟上。
        /// </summary>
        public static string[] GetRhinoAssemblyLocations()
        {
            IEnumerable<string> scriptChain =
                AiMo.Core.Hosting.HostRuntimeProbe.ScriptBaseChainAssemblies(typeof(AiMoCore.CSharpScriptInstance));
            if (IsNetCore(out DirectoryInfo rhinoCommonLoadedDirectory))
            {
                return new HashSet<string>()
                {
                    Path.Combine(rhinoCommonLoadedDirectory.Parent.FullName,"RhinoCommon.dll"),
                    typeof(global::Rhino.UI.ViewModel).Assembly.Location,
                    typeof(Eto.Forms.Window).Assembly.Location,
                }.Union(scriptChain).ToArray();
            }
else
            {
                return new HashSet<string>()
                {
                    typeof(RhinoApp).Assembly.Location,
                    typeof(global::Rhino.UI.ViewModel).Assembly.Location,
                    typeof(Eto.Forms.Window).Assembly.Location,
                }.Union(scriptChain).ToArray();
            }
        }

        /// <summary>
        /// 判断 RhinoCommon 所属运行时（NetCore/NetFramework）。
        /// </summary>
        static bool IsNetCore(out DirectoryInfo rhinoCommonLoadedDirectory)
        {
            Assembly rhinoCommmon = typeof(global::Rhino.Geometry.Mesh).Assembly;
            rhinoCommonLoadedDirectory = new FileInfo(rhinoCommmon.Location).Directory;
            var attributesData = rhinoCommmon.GetCustomAttributesData();
            var targetFrameworkAttribute = attributesData.FirstOrDefault(a => a.AttributeType == typeof(System.Runtime.Versioning.TargetFrameworkAttribute));
            if (targetFrameworkAttribute != null)
            {
                string frameworkName = (string)targetFrameworkAttribute.ConstructorArguments[0].Value;
                return frameworkName.StartsWith(".NETCoreApp", StringComparison.OrdinalIgnoreCase);
            }
            return false;
        }

        /// <summary>
        /// 捕获 Rhino 当前视图截图。
        /// </summary>
        public Bitmap GetScreenShot(Size size)
        {
            Bitmap bitmap = null;
            RhinoUiThread.Dispatcher.Invoke(new Action(() =>
            {
                if (!global::Rhino.Commands.Command.InCommand())
                    bitmap = RhinoDoc.ActiveDoc.Views.ActiveView.CaptureToBitmap(size);
            }));
            return bitmap;
        }
    }
}


