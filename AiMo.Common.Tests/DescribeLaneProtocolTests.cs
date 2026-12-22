// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Operations;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// host-integration 12.1 (audit I3): the host control plane describes one lane's catalog with schemas. The host
    /// half is shared (<see cref="ControlPipeProtocol.BuildDescribeLaneResponse"/>), so it is testable here; the two
    /// endpoint switch branches are pinned by source.
    /// </summary>
    [Collection(CapabilityRegistryCollection.Name)]
    public class DescribeLaneProtocolTests : IDisposable
    {
        const string Lane = "test-describe-lane";
        const string Broken = "test-describe-lane-broken";

        sealed class Ctx
        {
        }

        public sealed class Params
        {
            public string Name { get; set; } = "";
        }

        public sealed class Result
        {
            public int Count { get; set; }
        }

        public void Dispose()
        {
            CapabilityRegistry.Unregister(Lane);
            CapabilityRegistry.Unregister(Broken);
        }

        static CapabilityCatalog Catalog()
        {
            var catalog = new OperationCatalog<Ctx>();
            catalog.Register<Params, Result>("gh_probe", "1.0.0", TargetScopeSelector.GhDocument, OperationMutability.ReadOnly, (c, p) => new Result());
            catalog.Register<Params, Result>("gh_touch", "2.0.0", TargetScopeSelector.GhDocument, OperationMutability.Mutating, (c, p) => new Result());
            return catalog.Describe();
        }

        [Fact]
        public void ARegisteredLaneRoundTripsWithItsSchemasAndHash()
        {
            CapabilityCatalog expected = Catalog();
            CapabilityRegistry.Register(Lane, () => expected);

            string request = ControlPipeProtocol.BuildDescribeLaneRequest(Lane);
            Assert.True(ControlPipeProtocol.TryParseRequest(request, out ControlRequestFrame frame));
            Assert.Equal(ControlPipeProtocol.DescribeLaneVerb, frame.Verb);
            Assert.Equal(Lane, frame.Lane);

            string response = ControlPipeProtocol.BuildDescribeLaneResponse(frame.Lane);
            Assert.True(ControlPipeProtocol.TryParseDescribeLaneResponse(response, out CapabilityCatalog? catalog));
            Assert.Equal(expected.CatalogHash, catalog!.CatalogHash);
            Assert.Equal(expected.Operations.Select(d => d.Key), catalog.Operations.Select(d => d.Key));
            Assert.Equal(expected.Operations.Select(d => d.SchemaHash), catalog.Operations.Select(d => d.SchemaHash));
            Assert.All(catalog.Operations, d => Assert.False(string.IsNullOrEmpty(d.ParameterSchema)));
        }

        [Fact]
        public void UnknownEmptyOrFailingLanesAnswerLaneNotRegistered()
        {
            CapabilityRegistry.Register(Broken, () => throw new InvalidOperationException("boom"));
            foreach (string? lane in new[] { "no-such-lane", "", null, Broken })
            {
                string response = ControlPipeProtocol.BuildDescribeLaneResponse(lane);
                Assert.False(ControlPipeProtocol.TryParseDescribeLaneResponse(response, out _));
                Assert.True(ControlPipeProtocol.TryParseErrorResponse(response, out string code, out _));
                Assert.Equal(ControlPipeProtocol.StatusLaneNotRegistered, code);
            }
        }

        /// <summary>Older hosts reject unknown members: frames of every other verb must not grow the new fields.</summary>
        [Fact]
        public void OtherFramesStayByteCompatible()
        {
            Assert.DoesNotContain("\"Lane\"", ControlPipeProtocol.BuildStatusRequest(Guid.Empty, Guid.Empty, ""), StringComparison.Ordinal);
            Assert.DoesNotContain("\"Lane\"", ControlPipeProtocol.BuildCancelRunRequest(Guid.NewGuid()), StringComparison.Ordinal);
            Assert.DoesNotContain("\"Catalog\"", ControlPipeProtocol.BuildStatusResponse("Ready"), StringComparison.Ordinal);
            string routerFrame = ControlJson.Serialize(new RouterRequestFrame { V = RouterControlPipeProtocol.Version, Verb = RouterControlPipeProtocol.StatusVerb });
            Assert.DoesNotContain("DescribeLane", routerFrame, StringComparison.Ordinal);
        }

        [Fact]
        public void BothVerbTablesKnowDescribeLane()
        {
            Assert.Contains(ControlPipeProtocol.DescribeLaneVerb, ControlPipeProtocol.KnownVerbs);
            Assert.Contains(RouterControlPipeProtocol.DescribeLaneVerb, RouterControlPipeProtocol.KnownVerbs);
            Assert.DoesNotContain(RouterControlPipeProtocol.DescribeLaneVerb, RouterControlPipeProtocol.HostOnlyVerbs);
        }
    }
}
