// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using GH_IO.Serialization;
using GH_IO.Types;

namespace AiMo.GhArchive
{
    /// <summary>
    /// Archived public-interface facts of one definition, read offline for either storage format.
    ///
    /// This mirrors the Cloud GHX reader (<c>apps/cloud/src/design-workflows/gh-interface.ts</c>
    /// <c>extractGhxInterface</c>) so a binary <c>.gh</c> is judged by the same rules: sliders, explicit
    /// component sockets, persisted Data Trees with their exact paths, and the recorded library table.
    /// It does not infer a module API, deserialize geometry, load RhinoCommon/Grasshopper or run anything.
    /// Every structural surprise fails closed with <see cref="InvalidDataException"/>.
    /// </summary>
    public static class GhDefinitionInterface
    {
        public const string NumberSliderGuid = "57da07bd-ecab-415d-9d86-af36d7073abc";
        public const int MaxBytes = 64 * 1024 * 1024;
        const int MaxItemsPerBranch = 4096;

        public static GhDefinitionFacts Read(byte[] bytes, GhArchiveFormat format)
        {
            if (bytes == null) throw new ArgumentNullException(nameof(bytes));
            if (bytes.Length == 0 || bytes.Length > MaxBytes) throw new InvalidDataException("Definition size is outside the supported range.");
            GH_Archive archive = GhArchiveReader.Read(bytes, format);
            GH_IChunk root = archive.GetRootNode ?? throw new InvalidDataException("Archive has no root.");
            GH_Item? versionItem = Single(Items(root, "ArchiveVersion"));
            Require(versionItem != null && versionItem.Type == GH_Types.gh_version);
            GH_Version version = versionItem!._version;
            Require(version.major >= 0 && version.minor >= 0 && version.revision >= 0);

            GH_IChunk definition = One(root, "Definition") ?? throw new InvalidDataException("Archive has no Definition chunk.");
            GH_IChunk objectChunk = One(definition, "DefinitionObjects") ?? throw new InvalidDataException("Definition has no object list.");
            GH_IChunk[] objects = Indexed(Chunks(objectChunk, "Object"));
            Require(Field(objectChunk, "ObjectCount", GH_Types.gh_int32)?._int32 == objects.Length);

            var facts = new GhDefinitionFacts
            {
                ContentHash = "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(),
                Format = format == GhArchiveFormat.Xml ? "ghx" : "gh",
                ByteLength = bytes.LongLength,
                ArchiveVersion = new GhArchiveVersionFact { Major = version.major, Minor = version.minor, Revision = version.revision },
                ObjectCount = objects.Length,
            };

            GH_IChunk? libraries = One(definition, "GHALibraries");
            foreach (GH_IChunk library in libraries == null ? Array.Empty<GH_IChunk>() : Chunks(libraries, "Library"))
            {
                var entry = new GhLibraryFact
                {
                    Id = GuidText(library, "Id"),
                    Name = Text(library, "Name") ?? "",
                    Version = Text(library, "Version") ?? "",
                    AssemblyFullName = Text(library, "AssemblyFullName") ?? "",
                };
                // Same identity rule as GhAssetManifestBuilder.ReadLibraries (core rows share Guid.Empty).
                GhLibraryFact? same = facts.Dependencies.Libraries.FirstOrDefault(value => entry.Id == Guid.Empty.ToString("D")
                    ? value.Id == entry.Id && value.Name == entry.Name && value.Version == entry.Version
                    : value.Id == entry.Id);
                if (same == null) facts.Dependencies.Libraries.Add(entry);
                else Require(same.Name == entry.Name && same.Version == entry.Version && same.AssemblyFullName == entry.AssemblyFullName);
            }

            foreach (GH_IChunk item in objects)
            {
                GH_IChunk container = One(item, "Container") ?? throw new InvalidDataException("Object has no Container.");
                string objectId = GuidText(container, "InstanceGuid");
                string componentId = GuidText(item, "GUID");
                string? libraryId = Field(item, "Lib", GH_Types.gh_guid) == null ? null : GuidText(item, "Lib");
                if (!facts.Dependencies.ObjectTypes.Any(value => value.ComponentId == componentId && value.LibraryId == libraryId))
                    facts.Dependencies.ObjectTypes.Add(new GhObjectTypeFact { ComponentId = componentId, LibraryId = libraryId });
                ReadTrees(facts, container, objectId);

                if (componentId == NumberSliderGuid)
                {
                    GH_IChunk? slider = One(container, "Slider");
                    Require(slider != null && Field(container, "SourceCount", GH_Types.gh_int32)?._int32 == 0);
                    double Number(string key)
                    {
                        GH_Item? value = Field(slider!, key, GH_Types.gh_double);
                        Require(value != null && double.IsFinite(value!._double));
                        return value!._double;
                    }
                    var parameter = new GhSliderFact
                    {
                        Id = objectId, Name = Text(container, "Name") ?? "", Nickname = Text(container, "NickName") ?? "",
                        Minimum = Number("Min"), Maximum = Number("Max"), Value = Number("Value"),
                    };
                    Require(parameter.Minimum <= parameter.Value && parameter.Value <= parameter.Maximum);
                    facts.Parameters.Add(parameter);
                }

                GH_IChunk? variable = One(container, "ParameterData");
                foreach (string direction in new[] { "input", "output" })
                {
                    IEnumerable<GH_IChunk> ports = Chunks(container, "param_" + direction);
                    if (variable != null) ports = ports.Concat(Chunks(variable, direction == "input" ? "InputParam" : "OutputParam"));
                    foreach (GH_IChunk port in ports)
                    {
                        string id = GuidText(port, "InstanceGuid");
                        GH_Item[] sourceItems = IndexedItems(Items(port, "Source"));
                        string[] sources = sourceItems.Select(source =>
                        {
                            Require(source.Type == GH_Types.gh_guid);
                            return source._guid.ToString("D");
                        }).ToArray();
                        GH_Item? sourceCount = Field(port, "SourceCount", GH_Types.gh_int32);
                        Require(sourceCount == null || sourceCount._int32 == sources.Length);
                        facts.Ports.Add(new GhPortFact
                        {
                            Id = id, ObjectId = objectId, Direction = direction,
                            Name = Text(port, "Name") ?? "", Nickname = Text(port, "NickName") ?? "", Sources = sources,
                        });
                        ReadTrees(facts, port, id);
                    }
                }
            }

            // Do not certify tree preservation if an unfamiliar container hid persistent data.
            Require(CountPersistent(root) == facts.Trees.Count);
            Require(facts.Parameters.Select(value => value.Id).Distinct().Count() == facts.Parameters.Count);
            Require(facts.Ports.Select(value => value.Id).Distinct().Count() == facts.Ports.Count);
            // A readable library table is not complete requirements evidence; every object must name a recorded library.
            facts.Dependencies.Complete = libraries != null && facts.Dependencies.Libraries.Count > 0
                && facts.Dependencies.Libraries.All(value => value.Name.Length > 0 && value.Version.Length > 0)
                && facts.Dependencies.ObjectTypes.All(value => value.LibraryId != null && facts.Dependencies.Libraries.Any(library => library.Id == value.LibraryId));
            return facts;
        }

        static void ReadTrees(GhDefinitionFacts facts, GH_IChunk node, string ownerId)
        {
            GH_IChunk? persistent = One(node, "PersistentData");
            if (persistent == null) return;
            GH_IChunk[] branches = Indexed(Chunks(persistent, "Branch"));
            Require(Field(persistent, "Count", GH_Types.gh_int32)?._int32 == branches.Length);
            var paths = new HashSet<string>(StringComparer.Ordinal);
            var tree = new GhTreeFact { OwnerId = ownerId };
            foreach (GH_IChunk branch in branches)
            {
                string? path = Field(branch, "Path", GH_Types.gh_string)?._string;
                Require(path != null && System.Text.RegularExpressions.Regex.IsMatch(path!, @"^\{\d+(?:;\d+)*\}$") && paths.Add(path!));
                int[] indices = path!.Substring(1, path.Length - 2).Split(';').Select(part =>
                {
                    Require(int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out int value));
                    return value;
                }).ToArray();
                GH_IChunk[] values = Indexed(Chunks(branch, "Item"));
                Require(values.Length <= MaxItemsPerBranch && Field(branch, "Count", GH_Types.gh_int32)?._int32 == values.Length);
                tree.Branches.Add(new GhBranchFact
                {
                    Path = indices,
                    Items = values.Select(value => new GhTreeItemFact
                    {
                        Fields = (value.Items ?? new List<GH_Item>()).Select(field => new GhTreeItemField { Name = field.Name ?? "", Type = field.Type.ToString() }).ToArray(),
                    }).ToList(),
                });
            }
            facts.Trees.Add(tree);
        }

        static int CountPersistent(GH_IChunk node) =>
            (node.Name == "PersistentData" ? 1 : 0) + (node.Chunks ?? new List<GH_IChunk>()).Sum(CountPersistent);

        static void Require(bool fact)
        {
            if (!fact) throw new InvalidDataException("Unsupported or malformed Grasshopper archive.");
        }

        static IEnumerable<GH_IChunk> Chunks(GH_IChunk library, string name) =>
            (library.Chunks ?? new List<GH_IChunk>()).Where(chunk => chunk.Name == name);

        static IEnumerable<GH_Item> Items(GH_IChunk node, string name) =>
            (node.Items ?? new List<GH_Item>()).Where(item => item.Name == name);

        static T? Single<T>(IEnumerable<T> values) where T : class
        {
            T[] found = values.Take(2).ToArray();
            Require(found.Length <= 1);
            return found.FirstOrDefault();
        }

        static GH_IChunk? One(GH_IChunk node, string name) => Single(Chunks(node, name));

        /// <summary>A named scalar must carry exactly the expected GH type; a different type is malformed, not coerced.</summary>
        static GH_Item? Field(GH_IChunk node, string name, GH_Types type)
        {
            GH_Item? item = Single(Items(node, name));
            Require(item == null || item.Type == type);
            return item;
        }

        static string? Text(GH_IChunk node, string name) => Field(node, name, GH_Types.gh_string)?._string;

        static string GuidText(GH_IChunk node, string name)
        {
            GH_Item? item = Field(node, name, GH_Types.gh_guid);
            Require(item != null);
            return item!._guid.ToString("D");
        }

        static GH_IChunk[] Indexed(IEnumerable<GH_IChunk> chunks)
        {
            GH_IChunk[] sorted = chunks.OrderBy(chunk => chunk.Index).ToArray();
            for (int i = 0; i < sorted.Length; i++) Require(sorted[i].Index == i);
            return sorted;
        }

        static GH_Item[] IndexedItems(IEnumerable<GH_Item> items)
        {
            GH_Item[] sorted = items.OrderBy(item => item.Index).ToArray();
            for (int i = 0; i < sorted.Length; i++) Require(sorted[i].HasIndex && sorted[i].Index == i);
            return sorted;
        }
    }

    public sealed class GhDefinitionFacts
    {
        public string ContentHash { get; set; } = "";
        public string Format { get; set; } = "";
        public long ByteLength { get; set; }
        public GhArchiveVersionFact ArchiveVersion { get; set; } = new GhArchiveVersionFact();
        public int ObjectCount { get; set; }
        public List<GhSliderFact> Parameters { get; } = new List<GhSliderFact>();
        public List<GhPortFact> Ports { get; } = new List<GhPortFact>();
        public List<GhTreeFact> Trees { get; } = new List<GhTreeFact>();
        public GhDependencyFacts Dependencies { get; } = new GhDependencyFacts();
    }

    public sealed class GhArchiveVersionFact
    {
        public int Major { get; set; }
        public int Minor { get; set; }
        public int Revision { get; set; }
    }

    public sealed class GhSliderFact
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        public string Nickname { get; set; } = "";
        public double Minimum { get; set; }
        public double Maximum { get; set; }
        public double Value { get; set; }
    }

    public sealed class GhPortFact
    {
        public string Id { get; set; } = "";
        public string ObjectId { get; set; } = "";
        public string Direction { get; set; } = "";
        public string Name { get; set; } = "";
        public string Nickname { get; set; } = "";
        public string[] Sources { get; set; } = Array.Empty<string>();
    }

    public sealed class GhTreeFact
    {
        public string OwnerId { get; set; } = "";
        public List<GhBranchFact> Branches { get; } = new List<GhBranchFact>();
    }

    public sealed class GhBranchFact
    {
        public int[] Path { get; set; } = Array.Empty<int>();
        public List<GhTreeItemFact> Items { get; set; } = new List<GhTreeItemFact>();
    }

    public sealed class GhTreeItemFact
    {
        public GhTreeItemField[] Fields { get; set; } = Array.Empty<GhTreeItemField>();
    }

    public sealed class GhTreeItemField
    {
        public string Name { get; set; } = "";
        public string Type { get; set; } = "";
    }

    public sealed class GhDependencyFacts
    {
        public List<GhLibraryFact> Libraries { get; } = new List<GhLibraryFact>();
        public List<GhObjectTypeFact> ObjectTypes { get; } = new List<GhObjectTypeFact>();
        public bool Complete { get; set; }
    }

    public sealed class GhLibraryFact
    {
        public string Id { get; set; } = "";
        public string Name { get; set; } = "";
        public string Version { get; set; } = "";
        public string AssemblyFullName { get; set; } = "";
    }

    public sealed class GhObjectTypeFact
    {
        public string ComponentId { get; set; } = "";
        public string? LibraryId { get; set; }
    }
}
