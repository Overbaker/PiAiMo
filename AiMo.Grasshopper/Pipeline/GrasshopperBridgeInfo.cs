// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Grasshopper.Connector;
using Rhino;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;

namespace AiMo.Grasshopper.Pipeline
{
    class GrasshopperBridgeInfo
    {
        public bool HasBlockEdit { get; }
        public string[] RhinoAssemblyLocations { get; }
        public GrasshopperBridgeInfo()
        {
            RhinoAssemblyLocations = GetRhinoAssemblyLocations();
            HasBlockEdit = HasBlockEditPlugin();
        }
        public static bool HasBlockEditPlugin()
        {
            Guid id = Guid.Parse("02844255-3ba6-4b94-af8a-b4e495baff71");
            return global::Rhino.PlugIns.PlugIn.GetPlugInInfo(id) != null;
        }
        public string CurrentRhinoVersion => RhinoApp.Version.ToString();

        /// <summary>
        /// 获取 GH 侧程序集路径集合。脚本基类的**整条继承链**必须在内,理由同 RhinoBridgeInfo。
        /// </summary>
        public static string[] GetRhinoAssemblyLocations()
        {
            IEnumerable<string> scriptChain =
                AiMo.Core.Hosting.HostRuntimeProbe.ScriptBaseChainAssemblies(
                    typeof(AiMoCore.GHCSharpScriptInstance));
            if (IsNetCore(out DirectoryInfo rhinoCommonLoadedDirectory))
            {
                return new HashSet<string>()
                {
                    Path.Combine(rhinoCommonLoadedDirectory.Parent.FullName,"RhinoCommon.dll"),
                    typeof(global::Rhino.UI.ViewModel).Assembly.Location,
                    typeof(Eto.Forms.Window).Assembly.Location,
                    RhinoPluginLocator.CurrentAiMoGHALocation,
                    typeof(global::Grasshopper.Instances).Assembly.Location,
                    typeof(GH_IO.GH_ISerializable).Assembly.Location,
                }.Union(scriptChain).ToArray();
            }
            else
            {

                return new HashSet<string>()
                {
                    typeof(RhinoApp).Assembly.Location,
                    typeof(global::Rhino.UI.ViewModel).Assembly.Location,
                    typeof(Eto.Forms.Window).Assembly.Location,
                    RhinoPluginLocator.CurrentAiMoGHALocation,
                    typeof(global::Grasshopper.Instances).Assembly.Location,
                    typeof(GH_IO.GH_ISerializable).Assembly.Location,
                }.Union(scriptChain).ToArray();
            }
        }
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
        public Bitmap GetScreenShot(Size size)
        {
            Bitmap bitmap = null;
            GhUiThread.Dispatcher.Invoke(new Action(() =>
            {
                if (!global::Rhino.Commands.Command.InCommand())
                    bitmap = RhinoDoc.ActiveDoc.Views.ActiveView.CaptureToBitmap(size);
            }));
            return bitmap;
        }
    }
}
