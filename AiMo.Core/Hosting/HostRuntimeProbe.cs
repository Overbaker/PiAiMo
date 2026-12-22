// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using AiMo.Common.Execution;

namespace AiMo.Core.Hosting
{
    /// <summary>
    /// 宿主运行时探针:告诉编译方「我是哪一代、我的核心 BCL 在哪」。
    ///
    /// **为什么必须由宿主上报,而不是编译方自己取**:脚本由 Router(进程外, .NET 8)编译,
    /// 却要装载进宿主进程。编译方从前只能用**自己进程**的 TPA 作核心引用集 ——
    /// 给 Rhino 8 编时碰巧同代所以能用,给 Rhino 7(net48)编时就是错的:
    /// 编译全绿、装载才炸,而错因指向别处。
    ///
    /// 放 <c>AiMo.Core</c> 而不是各宿主一份:两个宿主的这段逻辑逐字相同,
    /// 且它背负「编译期与运行期核心程序集同源」这条不变量 —— 正是 design §5.2 判据说的「该合」。
    /// </summary>
    public static class HostRuntimeProbe
    {
        /// <summary>
        /// 本进程的运行时代次。
        ///
        /// 按**编译目标**判定而不是运行期探测:一份 net48 产物只可能跑在 .NET Framework 上
        /// (Rhino 8 装不上 net48 的 .rhp,Rhino 7 装不上 net8 的),两者一一对应。
        /// 运行期探测在这里只会多一层可能与事实不符的间接。
        /// </summary>
        public static HostRuntimeFlavor Current =>
#if NETFRAMEWORK
            HostRuntimeFlavor.NetFramework48;
#else
            HostRuntimeFlavor.NetCore8;
#endif

        /// <summary>
        /// 本代运行时的核心 BCL 引用集(全路径,已去重、已确认存在)。
        /// 取不到时返回空数组 —— 编译方据此报稳定错误码,而不是拿自己的引用集顶上去。
        /// </summary>
        public static string[] CoreAssemblyPaths()
        {
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
#if NETFRAMEWORK
            // .NET Framework 没有 TPA。运行时目录里的那一份就是脚本装载时会用到的那一份 ——
            // 与引用程序集(Reference Assemblies,需装开发包)不同,它在任何装了 Rhino 7 的机器上都在。
            string runtimeDirectory = System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory();
            foreach (string name in FrameworkCoreAssemblies)
            {
                Add(paths, Path.Combine(runtimeDirectory, name));
            }
#else
            // .NET 8:走 TPA 而不是 typeof(object).Assembly.Location —— 后者是实现程序集
            // System.Private.CoreLib,而 RhinoCommon 8 的签名引用的是 System.Runtime **门面**。
            // 只给实现程序集会让每个用到 Object/ValueType/Guid 的表达式都报 CS0012。TPA 两者都含。
            if (AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") is string trustedPlatformAssemblies)
            {
                foreach (string path in trustedPlatformAssemblies.Split(Path.PathSeparator))
                {
                    if (path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                    {
                        Add(paths, path);
                    }
                }
            }
#endif
            var ordered = new List<string>(paths);
            ordered.Sort(StringComparer.OrdinalIgnoreCase);
            return ordered.ToArray();
        }

        /// <summary>
        /// 沿脚本基类的**继承链**收集所在程序集(不含 <see cref="object"/>)。
        ///
        /// 🔴 **这条存在的理由是一次真实回归**（2026-08-30 在 windows-test-host 上由 5.8 抓到）:
        /// M2 把 <c>ScriptInstanceBase</c> 从两个宿主各一份合并进 <c>AiMo.Core</c> 之后,
        /// 宿主上报的引用集里仍然只有 <c>.rhp</c>/<c>.gha</c> 自己 —— 于是**每一段用户脚本**
        /// 都编不过:<c>CS0012 The type 'ScriptInstanceBase' is defined in an assembly that is not referenced</c>。
        /// 从 M2 起一直如此，而没有任何测试能发现它:仓内没有「拿真实宿主引用集去编一段用户脚本」的用例。
        ///
        /// **按继承链走而不是把 AiMo.Core 硬编码进去**:下一次把基类再拆到别处时,
        /// 这里自动跟上；硬编码则会在完全相同的位置再犯一次同样的错。
        /// </summary>
        public static IEnumerable<string> ScriptBaseChainAssemblies(Type scriptBaseType)
        {
            for (Type type = scriptBaseType; type != null && type != typeof(object); type = type.BaseType)
            {
                string location = type.Assembly.Location;
                if (!string.IsNullOrEmpty(location))
                {
                    yield return location;
                }
            }
        }

        static void Add(HashSet<string> paths, string candidate)
        {
            if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate))
            {
                paths.Add(Path.GetFullPath(candidate));
            }
        }

#if NETFRAMEWORK
        /// <summary>
        /// net48 上的核心集。**刻意是白名单而不是「目录里全部 .dll」**:
        /// 运行时目录下有 278 个 .dll，混着 WPF/ASP.NET 等一大批与脚本无关的程序集，
        /// 全量引用会让每次编译多读几百个 PE，且引入本不该被脚本看见的类型。
        ///
        /// 🔴 **这份清单第一版是猜的，实测漏了 6 个**（System.Management / System.Design /
        /// System.Runtime.Caching / System.ServiceModel / Microsoft.VisualBasic /
        /// System.ComponentModel.Annotations），而 netstandard 当时还被写到了不存在的
        /// <c>Facades\</c> 子目录下 —— 由于下面的 <c>Add</c> 先查 <c>File.Exists</c>，
        /// 那一条是**静默跳过**的，不会有任何症状。
        /// 现在这份来自实测：在装了 Rhino 7 的机器上对 RhinoCommon / Grasshopper / Rhino.UI / Eto
        /// 逐个 <c>GetReferencedAssemblies()</c> 取并集。要改它，请照同样的方法重新取一次，别再凭印象加减。
        /// </summary>
        static readonly string[] FrameworkCoreAssemblies =
        {
            // —— 第一组:宿主 SDK **实际引用**的（2026-08-30 在 windows-test-host 上用
            //    ReflectionOnlyLoadFrom + GetReferencedAssemblies 逐个读出来，不是猜的）。
            //    CS0012 只在编译器必须解析的**签名**里出现未引用程序集时触发，
            //    所以这一组是真正的必需集：漏一个，凡是碰到相关签名的表达式全部编不过。
            "mscorlib.dll",
            "System.dll",
            "System.Core.dll",
            "System.Drawing.dll",
            "System.Windows.Forms.dll",
            "System.Xml.dll",
            "System.Xml.Linq.dll",
            "System.Runtime.Serialization.dll",
            "System.Management.dll",          // RhinoCommon 7 引用
            "System.Data.dll",                // Grasshopper 7 引用
            "System.Design.dll",              // Grasshopper 7 引用
            "System.Runtime.Caching.dll",     // Grasshopper 7 / Rhino.UI 引用
            "System.ServiceModel.dll",        // Grasshopper 7 引用
            "Microsoft.VisualBasic.dll",      // Grasshopper 7 引用
            "netstandard.dll",                // **经 Eto 需要**，不是经 RhinoCommon
            "System.ComponentModel.Annotations.dll", // 同上，Eto 引用

            // —— 第二组:面向**用户脚本**的常用项。SDK 签名用不到它们，
            //    但脚本自己写 HttpClient/Complex/MEF 时要。缺了症状是 CS0246（找不到类型），
            //    比第一组的 CS0012 好定位得多，所以这一组是判断而非证据。
            "System.Numerics.dll",
            "System.Net.Http.dll",
            "System.ComponentModel.Composition.dll",
        };
#endif
    }
}
