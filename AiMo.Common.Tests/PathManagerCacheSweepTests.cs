// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using AiMo.Common.Paths;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 按龄清理的兜底扫描。
    ///
    /// 这段逻辑先前抄了两遍、各自读 <see cref="DateTime.Now"/> 与写死的目录,因此**一条测试也碰不到**;
    /// 而 GH 脚本交接包目录压根不在它的清单里 —— 每次双击电池写一个新 GUID 文件名,只增不减。
    /// </summary>
    public class PathManagerCacheSweepTests : IDisposable
    {
        readonly string folder = Path.Combine(Path.GetTempPath(), "aimo-sweep-" + Guid.NewGuid());

        public PathManagerCacheSweepTests() => Directory.CreateDirectory(folder);

        public void Dispose()
        {
            try { Directory.Delete(folder, recursive: true); } catch { }
        }

        string WriteAged(string name, TimeSpan age)
        {
            string path = Path.Combine(folder, name);
            File.WriteAllText(path, "x");
            File.SetCreationTimeUtc(path, DateTime.UtcNow - age);
            return path;
        }

        [Fact]
        public void DeletesFilesOlderThanMaxAge()
        {
            string stale = WriteAged("stale.GHScriptSource", TimeSpan.FromDays(2));

            int deleted = PathManager.ClearAgedFiles(folder, TimeSpan.FromDays(1), DateTime.Now);

            Assert.Equal(1, deleted);
            Assert.False(File.Exists(stale));
        }

        [Fact]
        public void KeepsFilesWithinMaxAge()
        {
            string fresh = WriteAged("fresh.GHScriptSource", TimeSpan.FromHours(2));

            int deleted = PathManager.ClearAgedFiles(folder, TimeSpan.FromDays(1), DateTime.Now);

            Assert.Equal(0, deleted);
            Assert.True(File.Exists(fresh));
        }

        [Fact]
        public void BoundaryAgeIsKept()
        {
            // 判据是「**早于**阈值」,恰好等于阈值的留着 —— 边界上宁可少删。
            string edge = WriteAged("edge.GHScriptSource", TimeSpan.FromDays(1));

            PathManager.ClearAgedFiles(folder, TimeSpan.FromDays(1), DateTime.Now.AddSeconds(-1));

            Assert.True(File.Exists(edge));
        }

        [Fact]
        public void MissingFolderIsNotAnError()
        {
            string missing = Path.Combine(Path.GetTempPath(), "aimo-absent-" + Guid.NewGuid());

            Assert.Equal(0, PathManager.ClearAgedFiles(missing, TimeSpan.FromDays(1), DateTime.Now));
        }

        [Fact]
        public void EmptyFolderArgumentIsNotAnError()
        {
            Assert.Equal(0, PathManager.ClearAgedFiles("", TimeSpan.FromDays(1), DateTime.Now));
        }

        [Fact]
        public void SubdirectoriesAreLeftAlone()
        {
            // 不递归:编译产物目录是 Debug/ 的子目录,由它自己那一轮处理,不能被上一轮连锅端。
            string child = Path.Combine(folder, "child");
            Directory.CreateDirectory(child);
            Directory.SetCreationTimeUtc(child, DateTime.UtcNow - TimeSpan.FromDays(5));

            PathManager.ClearAgedFiles(folder, TimeSpan.FromDays(1), DateTime.Now);

            Assert.True(Directory.Exists(child));
        }

        [Fact]
        public void GhHandoffFolderIsOnTheSweepList()
        {
            // 兜底清单必须包含交接包目录 —— 这正是先前漏掉的那个。
            string source = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Contracts, "Paths", "PathManager.cs"));

            Assert.Contains("GhScriptPackageIO.GhFolder", source);
        }
    }
}
