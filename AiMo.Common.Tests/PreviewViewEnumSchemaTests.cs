// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using AiMo.Common.Operations;
using AiMo.TestSupport;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// host-integration 9.5 / P8: <c>gh_prepare_preview.View</c> is published as an <c>enum</c> instead of a bare string
    /// with a hand-written check, so a guessed value such as "Perspective" is visible in the schema before dispatch.
    /// The GH DTO cannot be loaded here (no Grasshopper on Linux), so the schema/binding behaviour is pinned on a mirror
    /// of the same shape and the source is pinned to that shape.
    /// </summary>
    public class PreviewViewEnumSchemaTests
    {
        public enum PreviewView
        {
            oblique,
            front,
            current,
        }

        public sealed class Mirror
        {
            public bool? Fit { get; set; }
            public PreviewView? View { get; set; }
        }

        [Fact]
        public void OptionalEnumIsPublishedAsAnEnumAndStaysOptional()
        {
            JObject schema = JObject.Parse(OperationSchema.Generate(typeof(Mirror)));
            JObject view = (JObject)schema["properties"]!["View"]!;
            Assert.Equal("string", view["type"]!.Value<string>());
            Assert.Equal(new[] { "current", "front", "oblique" }, view["enum"]!.Values<string>().ToArray());
            string[] required = schema["required"]?.Values<string>().ToArray() ?? Array.Empty<string>();
            Assert.DoesNotContain("View", required);
            Assert.DoesNotContain("Fit", required);
        }

        [Fact]
        public void BindingAcceptsTheThreeWireValuesAndRejectsGuesses()
        {
            Assert.Null(OperationBinding.Bind<Mirror>(new JObject()).View);
            Assert.Equal(PreviewView.front, OperationBinding.Bind<Mirror>(new JObject { ["View"] = "front" }).View);
            Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<Mirror>(new JObject { ["View"] = "Perspective" }));
            Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<Mirror>(new JObject { ["View"] = 1 }));
        }

        [Fact]
        public void TheGrasshopperOperationUsesThatShapeAtANewVersion()
        {
            string source = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhPreviewPreparationOperations.cs"));
            Assert.Contains("public PreviewView? View { get; set; }", source, StringComparison.Ordinal);
            Assert.Contains("public bool? Fit { get; set; }", source, StringComparison.Ordinal);
            Assert.Contains("Add<Parameters, Result>(\"gh_prepare_preview\", \"1.2.0\"", source, StringComparison.Ordinal);
            Assert.DoesNotContain("public string View", source, StringComparison.Ordinal);
        }
    }
}
