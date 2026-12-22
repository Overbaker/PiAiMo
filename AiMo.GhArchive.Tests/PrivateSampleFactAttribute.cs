// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using Xunit;
using AiMo.TestSupport;
namespace AiMo.GhArchive.Tests
{
    /// <summary>
    /// A fact that needs a Grasshopper file from a private project. Those files are not published, so the
    /// fact is reported as skipped unless the file is placed in <c>TestData/gh-samples</c>.
    /// </summary>
    [AttributeUsage(AttributeTargets.Method)]
    public sealed class PrivateSampleFactAttribute : FactAttribute
    {
        public PrivateSampleFactAttribute(string fileName)
        {
            if (!File.Exists(Path.Combine(RepoLayout.RootPath("TestData", "gh-samples"), fileName)))
                Skip = "Private sample not published: " + fileName;
        }
    }
}
