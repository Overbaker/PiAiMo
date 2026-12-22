// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using AiMo.OfficialBaseline;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// host-integration 11.2 (spec "抽取器输出稳定"): the official rhinomcp baseline is extracted from McNeel's C#
    /// source, so its sha256 is only meaningful if the extractor is a pure, byte-stable function of that source.
    /// A fixed fixture pins the output byte for byte; permutations of file order, CRLF checkouts and
    /// formatting-only edits must not move it.
    /// </summary>
    public class OfficialBaselineExtractorTests
    {
        static readonly UpstreamInfo Upstream = new("https://example.invalid/rhinomcp", "0123456789abcdef0123456789abcdef01234567", "2026-07-16T00:00:00Z");

        const string ToolFile = @"namespace RhMcp.Tools;

[McpServerToolType]
public static class SaveDocTool
{
    public record struct Spec(string Key, double Value, string? Name = null);
    public record struct Saved(string Path, int Objects, Spec[] Specs);

    [McpServerTool(""save_doc"", ""Save Document"", false, true)]
    [Description(""Write the document. "" + ""No dialogs."")]
    public static string SaveDoc(
        RhinoDoc doc,
        [Description(""Absolute path"")] string path,
        [Description(""Specs to apply"")] Spec[] specs,
        [Description(""Overwrite"")] bool overwrite = true,
        [Description(""Optional label"")] string? label = null)
    {
        if (string.IsNullOrWhiteSpace(path)) return ""path is required."";
        if (!overwrite) return Err($""Refusing {path}"");
        return JsonSerializer.Serialize(new Saved(path, 3, specs));
    }

    static string Err(string message) => JsonSerializer.Serialize(new { ok = false, error = message });
}
";

        const string ReadOnlyFile = @"namespace RhMcp.Tools;

[McpServerToolType]
public static class ListTool
{
    [McpServerTool(""list_objects"", ""List"", true, false)]
    [Description(""List objects."")]
    public static string List(RhinoDoc doc, [Description(""Maximum"")] int limit = 1000)
    {
        var rows = doc.Objects.Take(limit).Select(o => new { id = o.Id.ToString(), name = o.Name ?? string.Empty }).ToArray();
        return JsonSerializer.Serialize(new { count = rows.Length, objects = rows });
    }
}
";

        /// <summary>A file outside the tool root: its records resolve types, it contributes no tools.</summary>
        const string ResourceFile = @"namespace RhMcp.Resources;
public readonly record struct Unused(string Error);
public static class Helper { [McpServerTool(""not_a_tool"")] public static string X() => ""x""; }
";

        static SourceFile[] Fixture() => new[]
        {
            new SourceFile("rhino/plugin/Tools/SaveDocTool.cs", ToolFile),
            new SourceFile("rhino/plugin/Tools/Sub/ListTool.cs", ReadOnlyFile),
            new SourceFile("rhino/plugin/Resources/Helper.cs", ResourceFile),
            new SourceFile("README.md", "not C#"),
        };

        [Fact]
        public void TheFixture_ExtractsToExactlyTheExpectedBytes()
        {
            string actual = OfficialBaselineExtractor.Extract(Fixture(), Upstream);
            Assert.Equal(Expected.Replace("\r\n", "\n"), actual);
        }

        [Fact]
        public void TwoRuns_AreByteIdentical()
        {
            Assert.Equal(
                OfficialBaselineExtractor.Extract(Fixture(), Upstream),
                OfficialBaselineExtractor.Extract(Fixture(), Upstream));
        }

        [Fact]
        public void FileOrder_CrlfCheckouts_AndFormattingOnlyEdits_DoNotMoveTheOutput()
        {
            string reference = OfficialBaselineExtractor.Extract(Fixture(), Upstream);

            SourceFile[] reversed = Fixture().Reverse().ToArray();
            Assert.Equal(reference, OfficialBaselineExtractor.Extract(reversed, Upstream));

            SourceFile[] crlf = Fixture().Select(f => f with { Text = f.Text.Replace("\n", "\r\n") }).ToArray();
            Assert.Equal(reference, OfficialBaselineExtractor.Extract(crlf, Upstream));

            SourceFile[] backslashes = Fixture().Select(f => f with { Path = f.Path.Replace('/', '\\') }).ToArray();
            Assert.Equal(reference, OfficialBaselineExtractor.Extract(backslashes, Upstream));

            SourceFile[] reformatted = Fixture()
                .Select(f => f with { Text = f.Text.Replace("string? label = null)", "string?   label   =   null )") })
                .ToArray();
            Assert.Equal(reference, OfficialBaselineExtractor.Extract(reformatted, Upstream));
        }

        [Fact]
        public void A_SurfaceEdit_DoesMoveTheOutput()
        {
            string reference = OfficialBaselineExtractor.Extract(Fixture(), Upstream);
            SourceFile[] edited = Fixture()
                .Select(f => f with { Text = f.Text.Replace("bool overwrite = true", "bool overwrite = false") })
                .ToArray();
            Assert.NotEqual(reference, OfficialBaselineExtractor.Extract(edited, Upstream));
        }

        [Fact]
        public void DuplicateToolNames_AreRefused()
        {
            SourceFile[] duplicated = Fixture()
                .Append(new SourceFile("rhino/plugin/Tools/Again.cs", ReadOnlyFile.Replace("class ListTool", "class ListAgain")))
                .ToArray();
            Assert.Throws<InvalidOperationException>(() => OfficialBaselineExtractor.Extract(duplicated, Upstream));
        }

        /// <summary>
        /// When a checkout of the pinned upstream commit is available (<c>AIMO_OFFICIAL_RHINOMCP_SOURCE</c>), the
        /// frozen baseline must be exactly what the extractor produces from it: the JSON is never edited by hand.
        /// Without the checkout this re-derivation cannot run; the recorded sha256 is still checked by the parity tests.
        /// </summary>
        [Fact]
        public void TheFrozenOfficialBaseline_IsTheExtractorOutputOfThePinnedCommit()
        {
            string? source = Environment.GetEnvironmentVariable("AIMO_OFFICIAL_RHINOMCP_SOURCE");
            if (string.IsNullOrEmpty(source)) return;

            string frozen = File.ReadAllText(RepoLayout.RootPath(OfficialParity.OfficialToolsPath.Split('/')));
            var upstream = OfficialParity.UpstreamOf(frozen);
            string extracted = OfficialBaselineExtractor.Extract(OfficialBaselineExtractor.ReadSources(source), upstream);
            Assert.Equal(frozen, extracted);
        }

        const string Expected = @"{
  ""format"": ""aimo.official-rhinomcp-baseline/1"",
  ""upstream"": {
    ""repository"": ""https://example.invalid/rhinomcp"",
    ""commit"": ""0123456789abcdef0123456789abcdef01234567"",
    ""committed"": ""2026-07-16T00:00:00Z"",
    ""note"": null,
    ""toolSources"": ""rhino/plugin/Tools/**/*.cs"",
    ""typeSources"": ""rhino/plugin/**/*.cs""
  },
  ""toolCount"": 2,
  ""tools"": [
    {
      ""name"": ""list_objects"",
      ""title"": ""List"",
      ""readOnly"": true,
      ""destructive"": false,
      ""description"": ""List objects."",
      ""source"": ""rhino/plugin/Tools/Sub/ListTool.cs"",
      ""method"": ""List"",
      ""returnType"": ""string"",
      ""hostParameters"": [
        ""RhinoDoc""
      ],
      ""parameters"": [
        {
          ""name"": ""limit"",
          ""type"": ""int"",
          ""jsonType"": ""integer"",
          ""nullable"": false,
          ""required"": false,
          ""default"": ""1000"",
          ""description"": ""Maximum""
        }
      ],
      ""results"": [
        {
          ""kind"": ""object"",
          ""fields"": [
            {
              ""name"": ""count"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""scalar"",
                ""jsonType"": ""integer""
              }
            },
            {
              ""name"": ""objects"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""array"",
                ""items"": {
                  ""kind"": ""object"",
                  ""fields"": [
                    {
                      ""name"": ""id"",
                      ""nullable"": false,
                      ""value"": {
                        ""kind"": ""scalar"",
                        ""jsonType"": ""string""
                      }
                    },
                    {
                      ""name"": ""name"",
                      ""nullable"": false,
                      ""value"": {
                        ""kind"": ""scalar"",
                        ""jsonType"": ""string""
                      }
                    }
                  ]
                }
              }
            }
          ]
        }
      ]
    },
    {
      ""name"": ""save_doc"",
      ""title"": ""Save Document"",
      ""readOnly"": false,
      ""destructive"": true,
      ""description"": ""Write the document. No dialogs."",
      ""source"": ""rhino/plugin/Tools/SaveDocTool.cs"",
      ""method"": ""SaveDoc"",
      ""returnType"": ""string"",
      ""hostParameters"": [
        ""RhinoDoc""
      ],
      ""parameters"": [
        {
          ""name"": ""path"",
          ""type"": ""string"",
          ""jsonType"": ""string"",
          ""nullable"": false,
          ""required"": true,
          ""default"": null,
          ""description"": ""Absolute path""
        },
        {
          ""name"": ""specs"",
          ""type"": ""Spec[]"",
          ""jsonType"": ""array"",
          ""nullable"": false,
          ""required"": true,
          ""default"": null,
          ""description"": ""Specs to apply"",
          ""itemJsonType"": ""object"",
          ""fields"": [
            {
              ""name"": ""Key"",
              ""type"": ""string"",
              ""jsonType"": ""string"",
              ""nullable"": false,
              ""required"": true,
              ""default"": null,
              ""description"": null
            },
            {
              ""name"": ""Value"",
              ""type"": ""double"",
              ""jsonType"": ""number"",
              ""nullable"": false,
              ""required"": true,
              ""default"": null,
              ""description"": null
            },
            {
              ""name"": ""Name"",
              ""type"": ""string?"",
              ""jsonType"": ""string"",
              ""nullable"": true,
              ""required"": false,
              ""default"": ""null"",
              ""description"": null
            }
          ]
        },
        {
          ""name"": ""overwrite"",
          ""type"": ""bool"",
          ""jsonType"": ""boolean"",
          ""nullable"": false,
          ""required"": false,
          ""default"": ""true"",
          ""description"": ""Overwrite""
        },
        {
          ""name"": ""label"",
          ""type"": ""string?"",
          ""jsonType"": ""string"",
          ""nullable"": true,
          ""required"": false,
          ""default"": ""null"",
          ""description"": ""Optional label""
        }
      ],
      ""results"": [
        {
          ""kind"": ""object"",
          ""fields"": [
            {
              ""name"": ""ok"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""scalar"",
                ""jsonType"": ""boolean""
              }
            },
            {
              ""name"": ""error"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""scalar"",
                ""jsonType"": ""string""
              }
            }
          ]
        },
        {
          ""kind"": ""object"",
          ""type"": ""Saved"",
          ""fields"": [
            {
              ""name"": ""Path"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""scalar"",
                ""jsonType"": ""string""
              }
            },
            {
              ""name"": ""Objects"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""scalar"",
                ""jsonType"": ""integer""
              }
            },
            {
              ""name"": ""Specs"",
              ""nullable"": false,
              ""value"": {
                ""kind"": ""array"",
                ""items"": {
                  ""kind"": ""object"",
                  ""type"": ""Spec"",
                  ""fields"": [
                    {
                      ""name"": ""Key"",
                      ""nullable"": false,
                      ""value"": {
                        ""kind"": ""scalar"",
                        ""jsonType"": ""string""
                      }
                    },
                    {
                      ""name"": ""Value"",
                      ""nullable"": false,
                      ""value"": {
                        ""kind"": ""scalar"",
                        ""jsonType"": ""number""
                      }
                    },
                    {
                      ""name"": ""Name"",
                      ""nullable"": true,
                      ""value"": {
                        ""kind"": ""scalar"",
                        ""jsonType"": ""string""
                      }
                    }
                  ]
                }
              }
            }
          ]
        },
        {
          ""kind"": ""text""
        }
      ]
    }
  ]
}
";
    }
}
