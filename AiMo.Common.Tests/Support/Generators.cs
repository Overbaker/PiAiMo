// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using AiMo.Common.Execution;
using AiMo.Common.Grasshopper;
using AiMo.Common.Targeting;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// v2 契约 DTO 的 CsCheck 生成器。文本使用策展集合(ASCII / 控制字符 / CJK / emoji 代理对 / 长 Unicode),
    /// 不含孤立代理项,以便直接相等断言;浮点约束为有限区间以避免 NaN/Infinity(STJ 默认拒绝)。
    /// </summary>
    static class Generators
    {
        static readonly Gen<char> AsciiChar = Gen.Int[32, 126].Select(i => (char)i);
        static readonly Gen<string> AsciiChunk = AsciiChar.Array[0, 16].Select(cs => new string(cs));

        public static readonly Gen<string> Text = Gen.OneOf(
            Gen.Const(""),
            Gen.Const("simple"),
            Gen.Const("你好世界 Rhino Grasshopper"),
            Gen.Const("emoji😀🚀🔧"),
            Gen.Const("ctrl\t\n\r\0 end"),
            Gen.Const("quote\"back\\slash/colon:eq=brace{}"),
            Gen.Const(new string('长', 200)),
            AsciiChunk);

        public static readonly Gen<string[]> TextArray = Text.Array[0, 4];

        public static Gen<T?> OrNull<T>(Gen<T> gen) where T : class =>
            Gen.OneOf(Gen.Const((T?)null), gen.Select(x => (T?)x));

        public static Gen<T?> OrNullValue<T>(Gen<T> gen) where T : struct =>
            Gen.OneOf(Gen.Const((T?)null), gen.Select(x => (T?)x));

        public static readonly Gen<ExecutionKind> Kinds =
            Gen.OneOfConst(ExecutionKind.Operation, ExecutionKind.CSharpCode, ExecutionKind.GhCode);

        public static readonly Gen<GroundingMode> GroundingModes =
            Gen.OneOfConst(GroundingMode.None, GroundingMode.Summary, GroundingMode.Delta, GroundingMode.Full);

        public static readonly Gen<CompilationPhase> CompilationPhases =
            Gen.OneOfConst(Enum.GetValues<CompilationPhase>());

        public static readonly Gen<ExecutionStatus> Statuses =
            Gen.OneOfConst(Enum.GetValues<ExecutionStatus>());

        public static readonly Gen<TargetKind> TargetKinds =
            Gen.OneOfConst(TargetKind.Rhino, TargetKind.Grasshopper);

        static readonly Gen<double> FiniteMs = Gen.Double[0.0, 100000.0];

        public static readonly Gen<SkillRunTargetSelector> Selectors =
            from kind in TargetKinds
            from rhinoDoc in Gen.Guid
            from instance in Gen.Guid
            from doc in Gen.Guid
            from docName in Text
            from compName in Text
            select new SkillRunTargetSelector
            {
                Kind = kind,
                RhinoDocumentId = rhinoDoc,
                InstanceId = instance,
                DocumentId = doc,
                DocumentName = docName,
                ComponentName = compName,
            };

        public static readonly Gen<SkillRunTargetInfo> TargetInfos =
            from rhinoDoc in Gen.Guid
            from doc in Gen.Guid
            from instance in Gen.Guid
            from generation in Gen.Long
            from docName in Text
            from docPath in Text
            from compName in Text
            from tag in Text
            select new SkillRunTargetInfo
            {
                RhinoDocumentId = rhinoDoc,
                DocumentId = doc,
                InstanceId = instance,
                TargetGeneration = generation,
                DocumentName = docName,
                DocumentPath = docPath,
                ComponentName = compName,
                DisplayTag = tag,
            };

        public static readonly Gen<EffectSet> Effects =
            from created in Gen.Guid.Array[0, 3]
            from deleted in Gen.Guid.Array[0, 3]
            select new EffectSet
            {
                CreatedIds = created,
                CreatedCount = created.Length,
                DeletedIds = deleted,
                DeletedCount = deleted.Length,
            };

        public static readonly Gen<UndoInfo> Undos =
            from runId in Gen.Guid
            from complete in Gen.Bool
            from label in Text
            select new UndoInfo { RunId = runId, Complete = complete, Label = label };

        public static readonly Gen<GroundingSummary> Groundings =
            from target in OrNull(Text)
            from selection in OrNull(Text)
            from view in OrNull(Text)
            from count in Gen.Int
            from canvas in OrNull(Text)
            from summary in Text
            from warnings in TextArray
            select new GroundingSummary
            {
                Target = target,
                Selection = selection,
                ActiveView = view,
                DocumentObjectCount = count,
                CanvasSummary = canvas,
                Summary = summary,
                Warnings = warnings,
            };

        public static readonly Gen<Timings> TimingsGen =
            from q in OrNullValue(Gen.DateTimeOffset)
            from s in OrNullValue(Gen.DateTimeOffset)
            from f in OrNullValue(Gen.DateTimeOffset)
            from cm in OrNullValue(FiniteMs)
            from rm in OrNullValue(FiniteMs)
            select new Timings { QueuedUtc = q, StartedUtc = s, FinishedUtc = f, CompileMs = cm, RunMs = rm };

        public static readonly Gen<GhParameterDescriptor> Params =
            from idx in Gen.Int
            from method in Text
            from name in Text
            from type in Text
            select new GhParameterDescriptor(idx, method, name, type);

        public static readonly Gen<GhScriptPackage> Packages =
            from usings in TextArray
            from mains in TextArray
            from funcs in TextArray
            from classes in TextArray
            from ext in TextArray
            from ps in Params.Array[0, 3]
            from hasPub in Gen.Bool
            from label in Text
            select new GhScriptPackage
            {
                Usings = usings,
                Mains = mains,
                Functions = funcs,
                Classes = classes,
                ExternalReferences = ext,
                Parameters = ps,
                HasPublicCustomizedClasses = hasPub,
                DisplayLabel = label,
            };

        public static readonly Gen<SkillRunRequest> SkillRunRequests =
            from runId in Gen.Guid
            from agent in Text
            from conv in Text
            from kind in Kinds
            from code in Text
            from resp in Text
            from target in Selectors
            from targetRef in Text
            from expGen in Gen.Long
            from undo in Text
            from grounding in GroundingModes
            from deadline in Gen.DateTimeOffset
            from author in Text
            from desc in Text
            from question in Text
            select new SkillRunRequest
            {
                RunId = runId,
                AgentId = agent,
                ConversationId = conv,
                Kind = kind,
                FullCode = code,
                ResponsePath = resp,
                Target = target,
                TargetRef = targetRef,
                ExpectedGeneration = expGen,
                UndoPolicy = undo,
                GroundingMode = grounding,
                DeadlineUtc = deadline,
                Author = author,
                Description = desc,
                Question = question,
            };

        public static readonly Gen<ExecutionRequest> ExecutionRequests =
            from runId in Gen.Guid
            from conv in Text
            from kind in Kinds
            from target in Selectors
            from asm in Text
            from ext in TextArray
            from gh in OrNull(Packages)
            from expGen in Gen.Long
            from undo in Text
            from grounding in GroundingModes
            from deadline in Gen.DateTimeOffset
            from cn in Gen.Bool
            select new ExecutionRequest
            {
                RunId = runId,
                ConversationId = conv,
                Kind = kind,
                Target = target,
                AssemblyPath = asm,
                ExternalAssemblyPaths = ext,
                GhScript = gh,
                ExpectedGeneration = expGen,
                UndoPolicy = undo,
                GroundingMode = grounding,
                DeadlineUtc = deadline,
                LangInCN = cn,
            };

        public static readonly Gen<ExecutionReport> ExecutionReports =
            from runId in Gen.Guid
            from conv in Text
            from status in Statuses
            from compileOk in Gen.Bool
            from diags in TextArray
            from phase in CompilationPhases
            from errCode in Text
            from errDetail in Text
            from prints in TextArray
            from warnings in TextArray
            from effects in OrNull(Effects)
            from undo in OrNull(Undos)
            from grounding in OrNull(Groundings)
            from summary in Text
            from resultType in Text
            from resultText in Text
            from windowShown in Gen.Bool
            from targetInfo in OrNull(TargetInfos)
            from timings in TimingsGen
            select new ExecutionReport
            {
                RunId = runId,
                ConversationId = conv,
                Status = status,
                CompileSucceeded = compileOk,
                CompileDiagnostics = diags,
                CompilationPhase = phase,
                ErrorCode = errCode,
                ErrorDetail = errDetail,
                Prints = prints,
                Warnings = warnings,
                Effects = effects,
                UndoInfo = undo,
                Grounding = grounding,
                Summary = summary,
                ResultType = resultType,
                ResultText = resultText,
                WindowShown = windowShown,
                TargetInfo = targetInfo,
                Timings = timings,
            };
    }
}
