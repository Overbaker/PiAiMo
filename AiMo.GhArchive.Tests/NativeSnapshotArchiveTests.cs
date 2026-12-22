// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Threading;
using AiMo.Common.Operations;
using AiMo.TestSupport;
using GH_IO.Serialization;
using GH_IO.Types;
using Xunit;

namespace AiMo.GhArchive.Tests
{
    public class NativeSnapshotArchiveTests
    {
        [Fact]
        public void SerializedRealDefinitionRemainsReadableAfterExclusiveSnapshotWrite()
        {
            string source = RepoLayout.RootPath("TestData", "gh-samples", "sample-渐变_区间映射-v2.gh");
            byte[] original = File.ReadAllBytes(source);
            var archive = GhArchiveReader.Read(original, GhArchiveFormat.Binary);
            byte[] snapshot = archive.Serialize_Binary();
            string path = Path.Combine(Path.GetTempPath(), Guid.NewGuid() + ".gh");
            try
            {
                var receipt = NativeSnapshotFile.WriteNew(path, snapshot, 64 * 1024 * 1024, CancellationToken.None);
                var restored = GhArchiveReader.ReadFile(path);
                Assert.Equal(110, ObjectCount(restored));
                Assert.Equal(ObjectCount(archive), ObjectCount(restored));
                Assert.Equal(snapshot, File.ReadAllBytes(path));
                Assert.Equal(snapshot.Length, receipt.ByteLength);
                Assert.Equal(original, File.ReadAllBytes(source));
                Assert.DoesNotContain(AppDomain.CurrentDomain.GetAssemblies(), assembly => assembly.GetName().Name == "Grasshopper" || assembly.GetName().Name == "RhinoCommon");
            }
            finally { File.Delete(path); }
        }

        static int ObjectCount(GH_Archive archive) => archive.GetRootNode.FindChunk("Definition").FindChunk("DefinitionObjects").Items.Cast<GH_Item>().Single(item => item.Name == "ObjectCount")._int32;
    }
}
