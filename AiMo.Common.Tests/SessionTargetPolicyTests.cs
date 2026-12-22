// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Xunit;

namespace AiMo.Common.Tests;

public class SessionTargetPolicyTests
{
    [Theory]
    [InlineData(TargetKind.Rhino, TargetScope.RhinoDocument)]
    [InlineData(TargetKind.Grasshopper, TargetScope.GhDocument)]
    [InlineData(TargetKind.Grasshopper, TargetScope.GhComponent)]
    [InlineData(TargetKind.Grasshopper, TargetScope.Host)]
    public void EveryIdentityDimensionIsCheckedIncludingEmptyTransitions(TargetKind kind, TargetScope scope)
    {
        var random = new Random(7194);
        for (int sample = 0; sample < 100; sample++)
        {
            Guid Id() { var bytes = new byte[16]; random.NextBytes(bytes); return new Guid(bytes); }
            var frozen = new SkillRunTargetInfo
            {
                RhinoDocumentId = sample % 2 == 0 ? Id() : Guid.Empty,
                DocumentId = scope == TargetScope.Host ? Guid.Empty : Id(),
                InstanceId = scope == TargetScope.GhComponent ? Id() : Guid.Empty,
                DocumentName = "frozen document", ComponentName = "frozen component",
            };
            ExecutionRequest Matching() => new()
            {
                Scope = scope,
                Target = new SkillRunTargetSelector
                {
                    Kind = kind, RhinoDocumentId = frozen.RhinoDocumentId,
                    DocumentId = frozen.DocumentId, InstanceId = frozen.InstanceId,
                    DocumentName = "untrusted name", ComponentName = "untrusted component",
                },
            };
            ExecutionRequest request = Matching();
            Assert.True(SessionTargetPolicy.TryNormalize(kind, scope, frozen, request, out var normalized, out _));
            Assert.NotSame(request.Target, normalized);
            Assert.Equal(frozen.DocumentName, normalized.DocumentName);
            Assert.Equal(frozen.ComponentName, normalized.ComponentName);
            Assert.Equal(frozen.RhinoDocumentId, normalized.RhinoDocumentId);
            Assert.Equal(frozen.DocumentId, normalized.DocumentId);
            Assert.Equal(frozen.InstanceId, normalized.InstanceId);

            Action<ExecutionRequest>[] mutations =
            {
                r => r.Scope = scope == TargetScope.Host ? TargetScope.GhDocument : TargetScope.Host,
                r => r.Target.Kind = kind == TargetKind.Rhino ? TargetKind.Grasshopper : TargetKind.Rhino,
                r => r.Target.RhinoDocumentId = frozen.RhinoDocumentId == Guid.Empty ? Id() : Guid.Empty,
                r => r.Target.DocumentId = frozen.DocumentId == Guid.Empty ? Id() : Guid.Empty,
                r => r.Target.InstanceId = frozen.InstanceId == Guid.Empty ? Id() : Guid.Empty,
                r => r.Target.DocumentId = Id(),
            };
            foreach (var mutate in mutations)
            {
                request = Matching();
                mutate(request);
                Assert.False(SessionTargetPolicy.TryNormalize(kind, scope, frozen, request, out _, out string detail));
                Assert.Contains("frozen session", detail);
            }
        }
    }

    [Fact]
    public void ForgedHostScopeIsRejectedBeforeAnyCallerCanChooseItsLeaseKey()
    {
        var frozen = new SkillRunTargetInfo { DocumentId = Guid.NewGuid() };
        var request = new ExecutionRequest
        {
            Scope = TargetScope.Host,
            Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper, DocumentId = frozen.DocumentId },
        };
        Assert.False(SessionTargetPolicy.TryNormalize(TargetKind.Grasshopper, TargetScope.GhDocument,
            frozen, request, out _, out string detail));
        Assert.Contains("Scope", detail);
    }
}
