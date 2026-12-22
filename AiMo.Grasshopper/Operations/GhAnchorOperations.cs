// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Canvas;
using AiMo.Common.Operations;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// Semantic anchors (host-integration 1.1–1.3, operation-catalog delta). Three single-object operations; batches go
    /// through <c>Sequence</c>. Anchor records live in the Cloud resource graph, never in the user's GH file, so the host
    /// side only reports facts at an exact generation:
    /// <list type="bullet">
    /// <item><c>gh_anchor_set</c> captures the facts of one object when the caller's generation is current.</item>
    /// <item><c>gh_anchor_resolve</c> is pure: GUID hit, or ordered candidates with exact wire-signature marks; a rebind
    /// proposal only for exactly one exact match. It never writes.</item>
    /// <item><c>gh_anchor_rebind</c> captures the facts of the chosen object when the generation is current and the object
    /// is a candidate (same type and normalized nickname). The Cloud applies it with a revision compare-and-swap.</item>
    /// </list>
    /// All three are ReadOnly for the document: they never change the canvas, never open an undo record and never
    /// solve. A stale generation is a typed refusal in the result (<c>Accepted = false</c>), not a side effect.
    /// </summary>
    sealed class GhAnchorOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        public const string GenerationMismatch = "generation_mismatch";
        public const string ObjectNotFound = "object_not_found";
        public const string NotACandidate = "not_a_candidate";

        public sealed class SetParameters : IValidatableParameters
        {
            public string Name { get; set; } = "";
            public Guid InstanceGuid { get; set; }
            /// <summary>The generation the caller observed; the write is refused unless it is current.</summary>
            public long DocumentGeneration { get; set; }

            public void Validate()
            {
                GhAnchors.RequireName(Name);
                if (InstanceGuid == Guid.Empty) throw new ArgumentException("InstanceGuid is required.");
                if (DocumentGeneration <= 0) throw new ArgumentException("DocumentGeneration must be the exact observed generation.");
            }
        }

        public sealed class ResolveParameters : IValidatableParameters
        {
            public string Name { get; set; } = "";
            public Guid InstanceGuid { get; set; }
            public Guid ComponentGuid { get; set; }
            public string Nickname { get; set; } = "";
            public string WireSignature { get; set; } = "";

            public void Validate()
            {
                GhAnchors.RequireName(Name);
                if (InstanceGuid == Guid.Empty || ComponentGuid == Guid.Empty)
                    throw new ArgumentException("InstanceGuid and ComponentGuid are required.");
            }
        }

        public sealed class RebindParameters : IValidatableParameters
        {
            public string Name { get; set; } = "";
            /// <summary>The instance the anchor currently records (for the Cloud's compare-and-swap).</summary>
            public Guid FromInstanceGuid { get; set; }
            public Guid ToInstanceGuid { get; set; }
            public Guid ComponentGuid { get; set; }
            public string Nickname { get; set; } = "";
            public long DocumentGeneration { get; set; }

            public void Validate()
            {
                GhAnchors.RequireName(Name);
                if (FromInstanceGuid == Guid.Empty || ToInstanceGuid == Guid.Empty || ComponentGuid == Guid.Empty)
                    throw new ArgumentException("FromInstanceGuid, ToInstanceGuid and ComponentGuid are required.");
                if (DocumentGeneration <= 0) throw new ArgumentException("DocumentGeneration must be the exact observed generation.");
            }
        }

        public sealed class WriteResult
        {
            public bool Accepted { get; set; }
            /// <summary>Empty when accepted; otherwise generation_mismatch, object_not_found or not_a_candidate.</summary>
            public string Reason { get; set; } = "";
            public string Name { get; set; } = "";
            public Guid DocumentId { get; set; }
            public long CurrentGeneration { get; set; }
            public Guid FromInstanceGuid { get; set; }
            public GhAnchorFacts Anchor { get; set; }
        }

        public sealed class ResolveResult
        {
            public string Name { get; set; } = "";
            public Guid DocumentId { get; set; }
            public long CurrentGeneration { get; set; }
            public string Status { get; set; } = GhAnchorStatus.NotFound;
            public GhAnchorFacts Object { get; set; }
            public GhAnchorFacts Proposal { get; set; }
            public GhAnchorCandidate[] Candidates { get; set; } = Array.Empty<GhAnchorCandidate>();
        }

        protected override void Register()
        {
            Add<SetParameters, WriteResult>("gh_anchor_set", "1.0.0", OperationMutability.ReadOnly, Set);
            Add<ResolveParameters, ResolveResult>("gh_anchor_resolve", "1.0.0", OperationMutability.ReadOnly, Resolve);
            Add<RebindParameters, WriteResult>("gh_anchor_rebind", "1.0.0", OperationMutability.ReadOnly, Rebind);
        }

        static WriteResult Set(GhOperationContext context, SetParameters parameters)
        {
            var result = Header(context, GhAnchors.RequireName(parameters.Name));
            if (!GhAnchors.GenerationMatches(parameters.DocumentGeneration, result.CurrentGeneration))
                return Refuse(result, GenerationMismatch);
            if (!Facts(context).TryGetValue(parameters.InstanceGuid, out GhAnchorFacts facts))
                return Refuse(result, ObjectNotFound);
            result.Accepted = true;
            result.Anchor = facts;
            return result;
        }

        static ResolveResult Resolve(GhOperationContext context, ResolveParameters parameters)
        {
            var recorded = new GhAnchorFacts
            {
                InstanceGuid = parameters.InstanceGuid,
                ComponentGuid = parameters.ComponentGuid,
                Nickname = GhAnchors.NormalizeNickname(parameters.Nickname),
                WireSignature = parameters.WireSignature ?? "",
            };
            GhAnchorResolution resolution = GhAnchors.Resolve(recorded, Facts(context).Values);
            context.ThrowIfCancelled();
            return new ResolveResult
            {
                Name = GhAnchors.RequireName(parameters.Name),
                DocumentId = context.Document.DocumentID,
                CurrentGeneration = GhTargetGenerations.Current(context.Document.DocumentID),
                Status = resolution.Status,
                Object = resolution.Object,
                Proposal = resolution.Proposal,
                Candidates = resolution.Candidates,
            };
        }

        static WriteResult Rebind(GhOperationContext context, RebindParameters parameters)
        {
            var result = Header(context, GhAnchors.RequireName(parameters.Name));
            result.FromInstanceGuid = parameters.FromInstanceGuid;
            if (!GhAnchors.GenerationMatches(parameters.DocumentGeneration, result.CurrentGeneration))
                return Refuse(result, GenerationMismatch);
            if (!Facts(context).TryGetValue(parameters.ToInstanceGuid, out GhAnchorFacts facts))
                return Refuse(result, ObjectNotFound);
            var recorded = new GhAnchorFacts { ComponentGuid = parameters.ComponentGuid, Nickname = parameters.Nickname ?? "" };
            if (!GhAnchors.IsCandidate(recorded, facts)) return Refuse(result, NotACandidate);
            result.Accepted = true;
            result.Anchor = facts;
            return result;
        }

        static WriteResult Header(GhOperationContext context, string name) => new WriteResult
        {
            Name = name,
            DocumentId = context.Document.DocumentID,
            CurrentGeneration = GhTargetGenerations.Current(context.Document.DocumentID),
        };

        static WriteResult Refuse(WriteResult result, string reason)
        {
            result.Accepted = false;
            result.Reason = reason;
            result.Anchor = null;
            return result;
        }

        /// <summary>Facts of every object from the same capture <c>gh_get_wire_graph</c> uses, plus object nicknames.</summary>
        static IReadOnlyDictionary<Guid, GhAnchorFacts> Facts(GhOperationContext context)
        {
            context.ThrowIfCancelled();
            WireGraphResult graph = GhWireGraphOperations.Capture(context);
            var nicknames = new Dictionary<Guid, string>();
            foreach (IGH_DocumentObject item in context.Document.Objects.ToArray())
                nicknames[item.InstanceGuid] = item.NickName ?? "";
            context.ThrowIfCancelled();
            return GhAnchors.FactsFromWireGraph(graph, nicknames);
        }
    }
}
