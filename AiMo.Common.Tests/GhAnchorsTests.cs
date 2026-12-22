// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Canvas;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// host-integration 1.3 / 1.4: nickname normalization, wire signature from the <c>gh_get_wire_graph</c> shape and the
    /// resolution invariants A1–A4 of design.md (A5 — concurrent rebind — is the Cloud record's compare-and-swap and is
    /// tested there, <c>apps/cloud/test/gh-anchors.test.ts</c>).
    /// </summary>
    public class GhAnchorsTests
    {
        static readonly Guid[] Types =
        {
            new Guid("11111111-0000-4000-8000-000000000001"),
            new Guid("11111111-0000-4000-8000-000000000002"),
            new Guid("11111111-0000-4000-8000-000000000003"),
        };

        static readonly string[] Nicknames = { "Width", " width", "WIDTH ", "Height", "Café", "Café", "" };

        // ------------------------------------------------------------ canvas generator

        sealed class Canvas
        {
            public List<WireObject> Objects = new List<WireObject>();
            public List<Wire> Wires = new List<Wire>();
            public Dictionary<Guid, string> Nicknames = new Dictionary<Guid, string>();

            public WireGraphResult Graph() => new WireGraphResult
            {
                Source = WireGraphSource.LiveDocument,
                Objects = Objects.ToArray(),
                Wires = Wires.ToArray(),
            };

            public IReadOnlyDictionary<Guid, GhAnchorFacts> Facts() => GhAnchors.FactsFromWireGraph(Graph(), Nicknames);
        }

        static WireObject Component(Guid id, Guid type) => new WireObject
        {
            Id = id,
            ComponentGuid = type,
            Kind = WireObjectKind.Component,
            Inputs = new[] { new PortInfo { Name = "A" }, new PortInfo { Name = "B" } },
            Outputs = new[] { new PortInfo { Name = "R" }, new PortInfo { Name = "S" } },
        };

        static Canvas Build(int count, int[] types, int[] names, (int From, int FromPort, int To, int ToPort)[] wires, Random random)
        {
            var canvas = new Canvas();
            for (int i = 0; i < count; i++)
            {
                var id = new Guid(Enumerable.Range(0, 16).Select(_ => (byte)random.Next(256)).ToArray());
                canvas.Objects.Add(Component(id, Types[types[i % types.Length] % Types.Length]));
                canvas.Nicknames[id] = Nicknames[names[i % names.Length] % Nicknames.Length];
            }
            foreach ((int from, int fromPort, int to, int toPort) in wires)
            {
                WireObject source = canvas.Objects[from % count], target = canvas.Objects[to % count];
                canvas.Wires.Add(new Wire
                {
                    From = new Endpoint { ObjectId = source.Id, PortName = source.Outputs[fromPort % 2].Name },
                    To = new Endpoint { ObjectId = target.Id, PortName = target.Inputs[toPort % 2].Name },
                });
            }
            return canvas;
        }

        static readonly Gen<Canvas> CanvasGen =
            Gen.Select(Gen.Int[1, 9], Gen.Int[0, 2].Array[9], Gen.Int[0, 6].Array[9],
                    Gen.Select(Gen.Int[0, 8], Gen.Int[0, 1], Gen.Int[0, 8], Gen.Int[0, 1]).Array[0, 14], Gen.Int)
                .Select((count, types, names, wires, seed) => Build(count, types, names, wires, new Random(seed)));

        static string Describe(GhAnchorFacts f) => $"{f.InstanceGuid}|{f.ComponentGuid}|{f.Nickname}|{f.WireSignature}";

        static string Describe(GhAnchorResolution r) =>
            r.Status + "#" + (r.Object == null ? "-" : Describe(r.Object)) + "#" + (r.Proposal == null ? "-" : Describe(r.Proposal))
            + "#" + string.Join(";", r.Candidates.Select(c => Describe(c.Facts) + (c.ExactMatch ? "!" : "")));

        // ------------------------------------------------------------ normalization and signature

        [Fact]
        public void NicknamesAreTrimmedComposedAndCaseFolded()
        {
            Assert.Equal("width", GhAnchors.NormalizeNickname("  WIDTH "));
            Assert.Equal(GhAnchors.NormalizeNickname("Café"), GhAnchors.NormalizeNickname("CAFÉ"));
            Assert.Equal("", GhAnchors.NormalizeNickname(null));
            Assert.Equal("", GhAnchors.NormalizeNickname(" \t "));
        }

        [Fact]
        public void SignatureIsAnOrderFreeMultisetHash() =>
            Gen.Select(Gen.Int[0, 1], Gen.Int[-1, 3], Gen.Int[0, 2], Gen.Int[0, 6]).Array[0, 12].Sample(parts =>
            {
                GhAnchorNeighbor[] neighbors = parts
                    .Select(p => new GhAnchorNeighbor(p.Item1 == 0 ? GhAnchorDirection.Input : GhAnchorDirection.Output, p.Item2, Types[p.Item3], Nicknames[p.Item4]))
                    .ToArray();
                string signature = GhAnchors.WireSignature(neighbors);
                Assert.Matches("^sha256:[0-9a-f]{64}$", signature);
                Assert.Equal(signature, GhAnchors.WireSignature(neighbors.Reverse()));
                if (neighbors.Length > 0)
                {
                    // Duplicates count: a multiset, not a set.
                    Assert.NotEqual(signature, GhAnchors.WireSignature(neighbors.Concat(new[] { neighbors[0] })));
                }
            });

        [Fact]
        public void DirectionIndexTypeAndNicknameEachChangeTheSignature()
        {
            var baseline = new GhAnchorNeighbor(GhAnchorDirection.Input, 0, Types[0], "Width");
            string signature = GhAnchors.WireSignature(new[] { baseline });
            Assert.Equal(signature, GhAnchors.WireSignature(new[] { new GhAnchorNeighbor(GhAnchorDirection.Input, 0, Types[0], " WIDTH") }));
            Assert.NotEqual(signature, GhAnchors.WireSignature(new[] { new GhAnchorNeighbor(GhAnchorDirection.Output, 0, Types[0], "Width") }));
            Assert.NotEqual(signature, GhAnchors.WireSignature(new[] { new GhAnchorNeighbor(GhAnchorDirection.Input, 1, Types[0], "Width") }));
            Assert.NotEqual(signature, GhAnchors.WireSignature(new[] { new GhAnchorNeighbor(GhAnchorDirection.Input, 0, Types[1], "Width") }));
            Assert.NotEqual(signature, GhAnchors.WireSignature(new[] { new GhAnchorNeighbor(GhAnchorDirection.Input, 0, Types[0], "Height") }));
            Assert.Throws<ArgumentOutOfRangeException>(() => new GhAnchorNeighbor("sideways", 0, Types[0], ""));
        }

        [Fact]
        public void FactsDoNotDependOnObjectOrWireOrder() =>
            Gen.Select(CanvasGen, Gen.Int).Sample((canvas, seed) =>
            {
                IReadOnlyDictionary<Guid, GhAnchorFacts> facts = canvas.Facts();
                var random = new Random(seed);
                var shuffled = new WireGraphResult
                {
                    Objects = canvas.Objects.OrderBy(_ => random.Next()).ToArray(),
                    Wires = canvas.Wires.OrderBy(_ => random.Next()).ToArray(),
                };
                IReadOnlyDictionary<Guid, GhAnchorFacts> again = GhAnchors.FactsFromWireGraph(shuffled, canvas.Nicknames);
                Assert.Equal(facts.Count, again.Count);
                foreach (KeyValuePair<Guid, GhAnchorFacts> entry in facts)
                    Assert.Equal(Describe(entry.Value), Describe(again[entry.Key]));
            });

        [Fact]
        public void TruncatedGraphsAreRefused()
        {
            Assert.Throws<ArgumentException>(() =>
                GhAnchors.FactsFromWireGraph(new WireGraphResult { Truncated = true }, new Dictionary<Guid, string>()));
        }

        // ------------------------------------------------------------ A1–A4

        /// <summary>A1: resolve changes neither the recorded anchor nor the document facts, and hands out copies.</summary>
        [Fact]
        public void A1_ResolveIsReadOnly() =>
            Gen.Select(CanvasGen, Gen.Int[0, 8], Gen.Bool).Sample((canvas, pick, remove) =>
            {
                GhAnchorFacts[] current = canvas.Facts().Values.ToArray();
                GhAnchorFacts recorded = current[pick % current.Length].Clone();
                if (remove) current = current.Where(f => f.InstanceGuid != recorded.InstanceGuid).ToArray();
                string recordedBefore = Describe(recorded);
                string[] currentBefore = current.Select(Describe).ToArray();

                GhAnchorResolution first = GhAnchors.Resolve(recorded, current);
                string snapshot = Describe(first);
                if (first.Object != null) first.Object.Nickname = "mutated";
                if (first.Proposal != null) first.Proposal.WireSignature = "mutated";
                foreach (GhAnchorCandidate candidate in first.Candidates) candidate.Facts.ComponentGuid = Guid.NewGuid();

                Assert.Equal(recordedBefore, Describe(recorded));
                Assert.Equal(currentBefore, current.Select(Describe).ToArray());
                Assert.Equal(snapshot, Describe(GhAnchors.Resolve(recorded, current)));
            });

        /// <summary>
        /// A2: a rebind is proposed exactly when one candidate's signature equals the recorded one. Duplicated objects
        /// (same type, nickname and neighbors) and shuffled inputs are generated on purpose.
        /// </summary>
        [Fact]
        public void A2_ProposalOnlyForExactlyOneExactMatch() =>
            Gen.Select(CanvasGen, Gen.Int[0, 8], Gen.Int[0, 3], Gen.Int).Sample((canvas, pick, copies, seed) =>
            {
                WireObject original = canvas.Objects[pick % canvas.Objects.Count];
                // Copy/paste: same type, nickname and incoming wires, new GUID — then delete the original.
                var random = new Random(seed);
                for (int i = 0; i < copies; i++)
                {
                    var copy = Component(Guid.NewGuid(), original.ComponentGuid);
                    canvas.Objects.Add(copy);
                    canvas.Nicknames[copy.Id] = canvas.Nicknames[original.Id];
                    foreach (Wire wire in canvas.Wires.Where(w => w.To.ObjectId == original.Id && w.From.ObjectId != original.Id).ToArray())
                        canvas.Wires.Add(new Wire { From = wire.From, To = new Endpoint { ObjectId = copy.Id, PortName = wire.To.PortName } });
                }
                GhAnchorFacts recorded = canvas.Facts()[original.Id];
                canvas.Objects.Remove(original);
                canvas.Wires.RemoveAll(w => w.From.ObjectId == original.Id || w.To.ObjectId == original.Id);
                GhAnchorFacts[] current = canvas.Facts().Values.OrderBy(_ => random.Next()).ToArray();

                GhAnchorResolution resolution = GhAnchors.Resolve(recorded, current);

                Assert.Null(resolution.Object);
                GhAnchorFacts[] expectedCandidates = current
                    .Where(f => f.ComponentGuid == recorded.ComponentGuid && f.Nickname == recorded.Nickname)
                    .OrderBy(f => f.InstanceGuid.ToString("D"), StringComparer.Ordinal)
                    .ToArray();
                Assert.Equal(expectedCandidates.Select(Describe), resolution.Candidates.Select(c => Describe(c.Facts)));
                GhAnchorFacts[] exact = expectedCandidates.Where(f => f.WireSignature == recorded.WireSignature).ToArray();
                Assert.Equal(exact.Select(Describe), resolution.Candidates.Where(c => c.ExactMatch).Select(c => Describe(c.Facts)));
                if (exact.Length == 1)
                {
                    Assert.Equal(GhAnchorStatus.RebindProposed, resolution.Status);
                    Assert.Equal(Describe(exact[0]), Describe(resolution.Proposal!));
                }
                else
                {
                    Assert.Null(resolution.Proposal);
                    Assert.Equal(expectedCandidates.Length == 0 ? GhAnchorStatus.NotFound : GhAnchorStatus.Candidates, resolution.Status);
                }
            });

        /// <summary>A3 (host half): a write is admitted only at the exact, non-zero observed generation.</summary>
        [Fact]
        public void A3_WritesNeedTheExactGeneration() =>
            Gen.Select(Gen.Long[-3, 20], Gen.Long[1, 20]).Sample((expected, actual) =>
                Assert.Equal(expected > 0 && expected == actual, GhAnchors.GenerationMatches(expected, actual)));

        /// <summary>A4: when the recorded GUID is present the answer ignores every other object.</summary>
        [Fact]
        public void A4_GuidHitIsIndependentOfDistractors() =>
            Gen.Select(CanvasGen, Gen.Int[0, 8], CanvasGen).Sample((canvas, pick, distractors) =>
            {
                GhAnchorFacts[] current = canvas.Facts().Values.ToArray();
                GhAnchorFacts target = current[pick % current.Length];
                // Distractors share the anchored object's type and nickname, and the recorded facts are stale.
                // A distractor is a different object: it never reuses an instance GUID from the current canvas.
                GhAnchorFacts[] noise = distractors.Facts().Values
                    .Where(f => current.All(c => c.InstanceGuid != f.InstanceGuid))
                    .Select(f => new GhAnchorFacts { InstanceGuid = f.InstanceGuid, ComponentGuid = target.ComponentGuid, Nickname = target.Nickname, WireSignature = f.WireSignature })
                    .ToArray();
                var recorded = new GhAnchorFacts { InstanceGuid = target.InstanceGuid, ComponentGuid = Types[0], Nickname = "stale", WireSignature = "sha256:" + new string('0', 64) };

                GhAnchorResolution alone = GhAnchors.Resolve(recorded, new[] { target });
                GhAnchorResolution noisy = GhAnchors.Resolve(recorded, current.Concat(noise).Reverse());
                Assert.Equal(GhAnchorStatus.Found, alone.Status);
                Assert.Equal(Describe(alone), Describe(noisy));
                Assert.Empty(noisy.Candidates);
                Assert.Equal(Describe(target), Describe(noisy.Object!));
            });

        // ------------------------------------------------------------ spec scenarios

        [Fact]
        public void CopiedTwiceWithoutEqualSignaturesAsksTheUser()
        {
            var canvas = new Canvas();
            var slider = Component(Guid.NewGuid(), Types[2]);
            var width = Component(Guid.NewGuid(), Types[0]);
            canvas.Objects.AddRange(new[] { slider, width });
            canvas.Nicknames[slider.Id] = "slider"; canvas.Nicknames[width.Id] = "window width";
            canvas.Wires.Add(new Wire { From = new Endpoint { ObjectId = slider.Id, PortName = "R" }, To = new Endpoint { ObjectId = width.Id, PortName = "A" } });
            GhAnchorFacts recorded = canvas.Facts()[width.Id];

            canvas.Objects.Remove(width);
            canvas.Wires.Clear();
            var copyA = Component(Guid.NewGuid(), Types[0]);
            var copyB = Component(Guid.NewGuid(), Types[0]);
            canvas.Objects.AddRange(new[] { copyA, copyB });
            canvas.Nicknames[copyA.Id] = "Window Width"; canvas.Nicknames[copyB.Id] = " window width";

            GhAnchorResolution resolution = GhAnchors.Resolve(recorded, canvas.Facts().Values);
            Assert.Equal(GhAnchorStatus.Candidates, resolution.Status);
            Assert.Equal(2, resolution.Candidates.Length);
            Assert.All(resolution.Candidates, c => Assert.False(c.ExactMatch));
            Assert.Null(resolution.Proposal);

            // Rewiring one copy exactly as the original was makes it the single exact match.
            canvas.Wires.Add(new Wire { From = new Endpoint { ObjectId = slider.Id, PortName = "R" }, To = new Endpoint { ObjectId = copyB.Id, PortName = "A" } });
            resolution = GhAnchors.Resolve(recorded, canvas.Facts().Values);
            Assert.Equal(GhAnchorStatus.RebindProposed, resolution.Status);
            Assert.Equal(copyB.Id, resolution.Proposal!.InstanceGuid);
            Assert.True(GhAnchors.IsCandidate(recorded, resolution.Proposal));
            Assert.False(GhAnchors.IsCandidate(recorded, canvas.Facts()[slider.Id]));
        }

        [Fact]
        public void NamesAreBoundedLabels()
        {
            Assert.Equal("window width", GhAnchors.RequireName("  window width "));
            Assert.Throws<ArgumentException>(() => GhAnchors.RequireName(" "));
            Assert.Throws<ArgumentException>(() => GhAnchors.RequireName(new string('x', 161)));
        }
    }
}
