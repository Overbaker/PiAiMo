// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;

// 文件概述: 本地缓存/脚本/临时编译文件路径管理。
// 评价: 目录职责集中，使用便捷。
// 建议: 清理逻辑可增加异常日志，避免吞掉潜在问题。
namespace AiMo.Common.Paths
{
    /// <summary>
    /// 统一管理本地缓存、脚本与临时文件路径。
    /// </summary>
    public static class PathManager
    {
        /// <summary>
        /// Roaming/AimoRhino/
        /// </summary>
        public static string MainFolder { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "AimoRhino");
        /// <summary>
        /// 储存本地库
        /// </summary>
        public static string ScriptsFolder { get; } = Path.Combine(MainFolder, "Scripts");
        /// <summary>
        /// 用户自定义命令存放目录。
        /// </summary>
        public static string CustomizedCommandsFolder { get; } = Path.Combine(MainFolder, "User Commands");
        /// <summary>
        /// Info
        /// </summary>
        public static string InfoTxt { get; } = Path.Combine(MainFolder, "Aimo.info");
        /// <summary>
        /// 用来放Debug的Log文件
        /// </summary>
        public static string DebugFolder { get; } = Path.Combine(MainFolder, "Debug");
        /// <summary>
        /// 临时编译产物目录（DLL/PDB/CS）。
        /// </summary>
        public static string TempDllFolder { get; } = Path.Combine(DebugFolder, "CompileCaches");
        /// <summary>
        /// 生成临时 C# 文件路径。
        /// </summary>
        public static string GetTempCSPath()
        {
            if (!Directory.Exists(TempDllFolder)) Directory.CreateDirectory(TempDllFolder);
            return Path.Combine(TempDllFolder, Guid.NewGuid().ToString() + ".cs");
        }

        /// <summary>
        /// 生成临时 DLL/PDB 路径。
        /// </summary>
        public static void GetTempDllPath(out string fileName, out string dllPath, out string pdbPath)
        {
            fileName = Guid.NewGuid().ToString();
            if (!Directory.Exists(TempDllFolder)) Directory.CreateDirectory(TempDllFolder);
            dllPath = Path.Combine(TempDllFolder, fileName + ".dll");
            pdbPath = Path.Combine(TempDllFolder, fileName + ".pdb");

        }
        /// <summary>
        /// 清理 1 天前的调试与缓存文件。
        ///
        /// **仅按龄删除,不知道谁在用。** 编译产物的回收已改由 <c>CompilationArtifactStore</c> 按组管理
        /// (缓存引用 + 执行凭据 + 隔离期 + 组龄四个条件全满足才删),那一套才是执行路径依赖的保证。
        /// 这里保留给日志文件,以及作为「上一任进程崩溃后留下的陈旧产物」的兜底 ——
        /// 一天的阈值足够长,不会碰到任何正在被装载的产物。
        ///
        /// 注意它**唯一的调用方历来是交互式编辑器**,所以纯 agent 使用的机器上从不发生清理;
        /// 这正是产物回收必须由执行侧自带、不能指望这里的原因。
        /// </summary>
        public static void ClearCaches()
        {
            ClearAgedFiles(DebugFolder, MaxCacheAge, DateTime.Now);
            ClearAgedFiles(TempDllFolder, MaxCacheAge, DateTime.Now);
            // GH 电池双击时写出的脚本交接包。正常路径由宿主在会话结束时自删
            // (PipeServer.DisposeCore);这里兜住编辑器启动失败/崩溃留下的残骸 ——
            // 每次双击一个新 GUID 文件名,没有兜底这个目录只增不减。
            ClearAgedFiles(Grasshopper.GhScriptPackageIO.GhFolder, MaxCacheAge, DateTime.Now);
        }

        /// <summary>按龄清理目录的兜底阈值。</summary>
        public static TimeSpan MaxCacheAge { get; } = TimeSpan.FromDays(1);

        /// <summary>
        /// 删掉 <paramref name="folder"/> 下创建时间早于 <paramref name="now"/> - <paramref name="maxAge"/> 的文件。
        /// 不递归、不碰子目录、删不掉就跳过 —— 这是兜底清理,不是回收保证
        /// (那是 <c>CompilationArtifactStore</c> 的职责)。
        ///
        /// 时间与目录都从外面给,是为了让它在测试里可验:先前这段逻辑抄了两遍、都读 <see cref="DateTime.Now"/>
        /// 与写死的目录,于是没有任何一条测试碰得到它。
        /// </summary>
        /// <returns>实际删除的文件数。</returns>
        public static int ClearAgedFiles(string folder, TimeSpan maxAge, DateTime now)
        {
            if (string.IsNullOrEmpty(folder)) return 0;
            DirectoryInfo directoryInfo = new DirectoryInfo(folder);
            if (!directoryInfo.Exists) return 0;

            FileInfo[] files;
            try
            {
                files = directoryInfo.GetFiles();
            }
            catch
            {
                return 0;
            }

            int deleted = 0;
            foreach (FileInfo info in files)
            {
                if (now - info.CreationTime <= maxAge) continue;
                try
                {
                    info.Delete();
                    deleted++;
                }
                catch
                {
                }
            }
            return deleted;
        }
    }
}
