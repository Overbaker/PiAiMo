// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    public class RhinoDocumentResolverTests
    {
        sealed class FakeDocSource : IRhinoDocumentSource
        {
            readonly HashSet<Guid> _open;
            public FakeDocSource(IEnumerable<Guid> open) => _open = new HashSet<Guid>(open);
            public bool IsOpen(Guid documentId) => _open.Contains(documentId);
        }

        // ---- Capture:显式命中 / 未指定 / 未找到,绝不回落 ActiveDoc ----
        [Fact]
        public void Capture_OpenDocument_Resolves()
        {
            Guid target = Guid.NewGuid();
            var source = new FakeDocSource(new[] { Guid.NewGuid(), target, Guid.NewGuid() });

            RhinoDocumentResolution res = RhinoDocumentResolver.Capture(target, source);

            Assert.True(res.IsResolved);
            Assert.Equal(RhinoDocumentResolutionStatus.Resolved, res.Status);
            Assert.Equal(target, res.DocumentId);
        }

        [Fact]
        public void Capture_EmptyRequest_IsTargetNotSpecified()
        {
            var source = new FakeDocSource(new[] { Guid.NewGuid() });

            RhinoDocumentResolution res = RhinoDocumentResolver.Capture(Guid.Empty, source);

            Assert.Equal(RhinoDocumentResolutionStatus.TargetNotSpecified, res.Status);
            Assert.Equal(Guid.Empty, res.DocumentId);
        }

        [Fact]
        public void Capture_RequestedNotOpen_FailsWithoutDriftingToOpenDoc()
        {
            Guid requested = Guid.NewGuid();
            Guid otherOpen = Guid.NewGuid();
            var source = new FakeDocSource(new[] { otherOpen }); // requested 不在其中

            RhinoDocumentResolution res = RhinoDocumentResolver.Capture(requested, source);

            Assert.Equal(RhinoDocumentResolutionStatus.TargetDocumentNotFound, res.Status);
            // 关键:不静默漂移到 otherOpen(即 ActiveDoc 语义),命中 id 恒为 Empty。
            Assert.Equal(Guid.Empty, res.DocumentId);
            Assert.NotEqual(otherOpen, res.DocumentId);
        }

        // ---- Revalidate:运行前复核,漂移报 TargetChanged ----
        [Fact]
        public void Revalidate_StillOpen_Resolves()
        {
            Guid captured = Guid.NewGuid();
            var source = new FakeDocSource(new[] { captured });

            RhinoDocumentResolution res = RhinoDocumentResolver.Revalidate(captured, source);

            Assert.True(res.IsResolved);
            Assert.Equal(captured, res.DocumentId);
        }

        [Fact]
        public void Revalidate_CapturedClosedDuringRun_IsTargetChanged()
        {
            Guid captured = Guid.NewGuid();
            var source = new FakeDocSource(Array.Empty<Guid>()); // 运行期已关闭

            RhinoDocumentResolution res = RhinoDocumentResolver.Revalidate(captured, source);

            Assert.Equal(RhinoDocumentResolutionStatus.TargetChanged, res.Status);
            Assert.Equal(Guid.Empty, res.DocumentId);
        }

        // ---- ToErrorCode 稳定映射 ----
        [Fact]
        public void ToErrorCode_MapsEachStatus()
        {
            Assert.Equal("", new RhinoDocumentResolution(RhinoDocumentResolutionStatus.Resolved, Guid.NewGuid()).ToErrorCode());
            Assert.Equal(SkillErrorCodes.TargetDocumentNotFound, new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetDocumentNotFound, Guid.Empty).ToErrorCode());
            Assert.Equal(SkillErrorCodes.TargetChanged, new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetChanged, Guid.Empty).ToErrorCode());
            Assert.Equal(SkillErrorCodes.TargetInfoMissing, new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetNotSpecified, Guid.Empty).ToErrorCode());
        }

        [Fact]
        public void NullSource_Throws()
        {
            Assert.Throws<ArgumentNullException>(() => RhinoDocumentResolver.Capture(Guid.NewGuid(), null));
            Assert.Throws<ArgumentNullException>(() => RhinoDocumentResolver.Revalidate(Guid.NewGuid(), null));
        }

        // ---- PBT:切文档不漂移 —— Capture 命中恒等于请求 id,失败恒为 Empty,永不选中其它打开文档 ----
        [Fact]
        public void Capture_NeverDrifts_NoDropToActiveDoc()
        {
            Gen<(List<Guid> open, Guid requested)> cases =
                from a in Gen.Guid
                from b in Gen.Guid
                from c in Gen.Guid
                from ia in Gen.Bool
                from ib in Gen.Bool
                from ic in Gen.Bool
                from mode in Gen.Int[0, 3]
                from other in Gen.Guid
                select BuildCase(a, b, c, ia, ib, ic, mode, other);

            cases.Sample(t =>
            {
                var source = new FakeDocSource(t.open);
                RhinoDocumentResolution res = RhinoDocumentResolver.Capture(t.requested, source);

                if (t.requested == Guid.Empty)
                {
                    Assert.Equal(RhinoDocumentResolutionStatus.TargetNotSpecified, res.Status);
                    Assert.Equal(Guid.Empty, res.DocumentId);
                }
                else if (source.IsOpen(t.requested))
                {
                    Assert.Equal(RhinoDocumentResolutionStatus.Resolved, res.Status);
                    Assert.Equal(t.requested, res.DocumentId);
                }
                else
                {
                    Assert.Equal(RhinoDocumentResolutionStatus.TargetDocumentNotFound, res.Status);
                    Assert.Equal(Guid.Empty, res.DocumentId);
                }

                // 不变量:命中的文档 id 只能是 Empty 或恰为请求 id —— 永不漂移到别的打开文档。
                Assert.True(res.DocumentId == Guid.Empty || res.DocumentId == t.requested);
            }, iter: 1000);
        }

        static (List<Guid> open, Guid requested) BuildCase(
            Guid a, Guid b, Guid c, bool ia, bool ib, bool ic, int mode, Guid other)
        {
            var open = new List<Guid>();
            if (ia) open.Add(a);
            if (ib) open.Add(b);
            if (ic) open.Add(c);

            Guid requested;
            switch (mode)
            {
                case 0: requested = Guid.Empty; break; // 未指定
                case 1: requested = a; break;          // 可能打开(视 ia)
                case 2: requested = b; break;          // 可能打开(视 ib)
                default: requested = other; break;     // 几乎必然未打开
            }
            return (open, requested);
        }
    }
}
