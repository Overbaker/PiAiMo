// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// The facts a semantic anchor records about one Grasshopper object (host-integration design D1–D3).
    /// Only facts that survive a copy/paste are compared when the instance GUID is gone: component type,
    /// normalized nickname and the neighbor wire signature.
    /// </summary>
    public sealed class GhAnchorFacts
    {
        public Guid InstanceGuid { get; set; }

        public Guid ComponentGuid { get; set; }

        /// <summary>Normalized (trimmed, NFC, case-folded) nickname; see <see cref="GhAnchors.NormalizeNickname"/>.</summary>
        public string Nickname { get; set; } = "";

        /// <summary><c>sha256:&lt;64 lowercase hex&gt;</c> of the neighbor multiset; see <see cref="GhAnchors.WireSignature"/>.</summary>
        public string WireSignature { get; set; } = "";

        public GhAnchorFacts Clone() => new GhAnchorFacts
        {
            InstanceGuid = InstanceGuid,
            ComponentGuid = ComponentGuid,
            Nickname = Nickname,
            WireSignature = WireSignature,
        };
    }

    /// <summary>One wired parameter as seen from the anchored object (design D3).</summary>
    public readonly struct GhAnchorNeighbor
    {
        public GhAnchorNeighbor(string direction, int parameterIndex, Guid connectedComponentGuid, string connectedNickname)
        {
            if (direction != GhAnchorDirection.Input && direction != GhAnchorDirection.Output)
                throw new ArgumentOutOfRangeException(nameof(direction));
            Direction = direction;
            ParameterIndex = parameterIndex;
            ConnectedComponentGuid = connectedComponentGuid;
            ConnectedNickname = GhAnchors.NormalizeNickname(connectedNickname);
        }

        public string Direction { get; }

        public int ParameterIndex { get; }

        public Guid ConnectedComponentGuid { get; }

        public string ConnectedNickname { get; }
    }

    public static class GhAnchorDirection
    {
        public const string Input = "in";

        public const string Output = "out";
    }

    public sealed class GhAnchorCandidate
    {
        public GhAnchorFacts Facts { get; set; } = new GhAnchorFacts();

        /// <summary>True when the candidate's wire signature equals the recorded one.</summary>
        public bool ExactMatch { get; set; }
    }

    /// <summary>Resolution outcome. Only <see cref="Found"/> and <see cref="RebindProposed"/> name an object.</summary>
    public static class GhAnchorStatus
    {
        public const string Found = "found";

        public const string RebindProposed = "rebind_proposed";

        public const string Candidates = "candidates";

        public const string NotFound = "anchor_not_found";
    }

    public sealed class GhAnchorResolution
    {
        public string Status { get; set; } = GhAnchorStatus.NotFound;

        /// <summary>The recorded object itself, only when its instance GUID is present.</summary>
        public GhAnchorFacts? Object { get; set; }

        /// <summary>The single exact-match candidate, only for <see cref="GhAnchorStatus.RebindProposed"/>. Never applied here.</summary>
        public GhAnchorFacts? Proposal { get; set; }

        /// <summary>Same type and normalized nickname, ordered by instance GUID; empty when the GUID was found.</summary>
        public GhAnchorCandidate[] Candidates { get; set; } = Array.Empty<GhAnchorCandidate>();
    }

    /// <summary>
    /// Pure core of <c>gh_anchor_set</c> / <c>gh_anchor_resolve</c> / <c>gh_anchor_rebind</c>. No host types: the live
    /// operations feed it the facts of the open document, tests feed it generated canvases.
    /// Resolution never guesses: a GUID hit wins outright; otherwise a rebind is only proposed when exactly one
    /// candidate has an equal wire signature, and nothing here writes a record.
    /// </summary>
    public static class GhAnchors
    {
        /// <summary>Trim, Unicode NFC, case fold (design D2). Null is treated as empty.</summary>
        public static string NormalizeNickname(string? nickname)
        {
            string value = (nickname ?? "").Trim().Normalize(NormalizationForm.FormC);
            return value.ToLowerInvariant().Normalize(NormalizationForm.FormC);
        }

        /// <summary>
        /// SHA-256 over the sorted multiset of (direction, parameter index, connected type GUID, connected normalized
        /// nickname). Order of input neighbors never matters; duplicates count.
        /// </summary>
        public static string WireSignature(IEnumerable<GhAnchorNeighbor> neighbors)
        {
            if (neighbors == null) throw new ArgumentNullException(nameof(neighbors));
            string[] lines = neighbors
                .Select(n => n.Direction + "|" + n.ParameterIndex.ToString(System.Globalization.CultureInfo.InvariantCulture)
                    + "|" + n.ConnectedComponentGuid.ToString("D") + "|"
                    + n.ConnectedNickname.Length.ToString(System.Globalization.CultureInfo.InvariantCulture) + ":" + n.ConnectedNickname)
                .ToArray();
            Array.Sort(lines, StringComparer.Ordinal);
            byte[] bytes = Encoding.UTF8.GetBytes(string.Join("\n", lines));
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(bytes);
                var builder = new StringBuilder("sha256:", 7 + hash.Length * 2);
                foreach (byte b in hash) builder.Append(b.ToString("x2", System.Globalization.CultureInfo.InvariantCulture));
                return builder.ToString();
            }
        }

        /// <summary>
        /// Facts for every object of an (unclamped) <c>gh_get_wire_graph</c> result. <paramref name="nicknames"/> maps
        /// instance GUID → raw object nickname (the wire graph carries port nicknames only). Wire endpoints name ports by
        /// name; the parameter index is the port's position on that side (a standalone parameter is its own port 0).
        /// </summary>
        public static IReadOnlyDictionary<Guid, GhAnchorFacts> FactsFromWireGraph(
            WireGraphResult graph, IReadOnlyDictionary<Guid, string> nicknames)
        {
            if (graph == null) throw new ArgumentNullException(nameof(graph));
            if (nicknames == null) throw new ArgumentNullException(nameof(nicknames));
            if (graph.Truncated) throw new ArgumentException("Anchor facts need the complete, unclamped wire graph.", nameof(graph));

            var objects = new Dictionary<Guid, WireObject>();
            foreach (WireObject item in graph.Objects) objects[item.Id] = item;

            var neighbors = new Dictionary<Guid, List<GhAnchorNeighbor>>();
            foreach (Guid id in objects.Keys) neighbors[id] = new List<GhAnchorNeighbor>();

            foreach (Wire wire in graph.Wires)
            {
                if (!objects.TryGetValue(wire.From.ObjectId, out WireObject? from)) continue;
                if (!objects.TryGetValue(wire.To.ObjectId, out WireObject? to)) continue;
                neighbors[to.Id].Add(new GhAnchorNeighbor(GhAnchorDirection.Input, PortIndex(to.Inputs, to, wire.To.PortName),
                    from.ComponentGuid, NicknameOf(nicknames, from.Id)));
                neighbors[from.Id].Add(new GhAnchorNeighbor(GhAnchorDirection.Output, PortIndex(from.Outputs, from, wire.From.PortName),
                    to.ComponentGuid, NicknameOf(nicknames, to.Id)));
            }

            var facts = new Dictionary<Guid, GhAnchorFacts>();
            foreach (WireObject item in objects.Values)
            {
                facts[item.Id] = new GhAnchorFacts
                {
                    InstanceGuid = item.Id,
                    ComponentGuid = item.ComponentGuid,
                    Nickname = NormalizeNickname(NicknameOf(nicknames, item.Id)),
                    WireSignature = WireSignature(neighbors[item.Id]),
                };
            }
            return facts;
        }

        static string NicknameOf(IReadOnlyDictionary<Guid, string> nicknames, Guid id) =>
            nicknames.TryGetValue(id, out string? value) ? value ?? "" : "";

        static int PortIndex(PortInfo[] ports, WireObject owner, string portName)
        {
            for (int i = 0; i < ports.Length; i++)
                if (string.Equals(ports[i].Name, portName, StringComparison.Ordinal)) return i;
            // A standalone parameter has no input list: it is its own single port.
            return ports.Length == 0 && owner.Inputs.Length == 0 ? 0 : -1;
        }

        /// <summary>
        /// Read-only resolution of a recorded anchor against the current facts of one document (design D4).
        /// Neither argument is modified; the result holds copies.
        /// </summary>
        public static GhAnchorResolution Resolve(GhAnchorFacts recorded, IEnumerable<GhAnchorFacts> current)
        {
            if (recorded == null) throw new ArgumentNullException(nameof(recorded));
            if (current == null) throw new ArgumentNullException(nameof(current));
            GhAnchorFacts[] all = current.ToArray();

            GhAnchorFacts? hit = all.FirstOrDefault(f => f.InstanceGuid == recorded.InstanceGuid);
            if (hit != null) return new GhAnchorResolution { Status = GhAnchorStatus.Found, Object = hit.Clone() };

            string nickname = NormalizeNickname(recorded.Nickname);
            GhAnchorCandidate[] candidates = all
                .Where(f => f.ComponentGuid == recorded.ComponentGuid && NormalizeNickname(f.Nickname) == nickname)
                .OrderBy(f => f.InstanceGuid.ToString("D"), StringComparer.Ordinal)
                .Select(f => new GhAnchorCandidate
                {
                    Facts = f.Clone(),
                    ExactMatch = !string.IsNullOrEmpty(recorded.WireSignature)
                        && string.Equals(f.WireSignature, recorded.WireSignature, StringComparison.Ordinal),
                })
                .ToArray();

            GhAnchorCandidate[] exact = candidates.Where(c => c.ExactMatch).ToArray();
            if (exact.Length == 1)
            {
                return new GhAnchorResolution
                {
                    Status = GhAnchorStatus.RebindProposed,
                    Proposal = exact[0].Facts.Clone(),
                    Candidates = candidates,
                };
            }
            return new GhAnchorResolution
            {
                Status = candidates.Length == 0 ? GhAnchorStatus.NotFound : GhAnchorStatus.Candidates,
                Candidates = candidates,
            };
        }

        /// <summary>A write is admitted only at the exact, non-zero generation the caller observed.</summary>
        public static bool GenerationMatches(long expected, long actual) => expected > 0 && expected == actual;

        /// <summary>
        /// A rebind may only move an anchor to an object of the recorded type and normalized nickname — the same filter
        /// that produces candidates. A user choice among candidates passes; an arbitrary object never does.
        /// </summary>
        public static bool IsCandidate(GhAnchorFacts recorded, GhAnchorFacts target)
        {
            if (recorded == null) throw new ArgumentNullException(nameof(recorded));
            if (target == null) throw new ArgumentNullException(nameof(target));
            return target.ComponentGuid == recorded.ComponentGuid
                && NormalizeNickname(target.Nickname) == NormalizeNickname(recorded.Nickname);
        }

        /// <summary>Anchor names are user labels: 1–160 characters after trimming.</summary>
        public static string RequireName(string? name)
        {
            string value = (name ?? "").Trim();
            if (value.Length == 0 || value.Length > 160) throw new ArgumentException("Anchor name must contain 1 to 160 characters.");
            return value;
        }
    }
}
