// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

namespace AiMo.Common.Hosting
{
    public sealed class LoadedAssemblyIdentity
    {
        public string Name { get; set; } = "";
        public string Version { get; set; } = "";
        [Newtonsoft.Json.JsonProperty(NullValueHandling = Newtonsoft.Json.NullValueHandling.Ignore)]
        public string? ModuleVersionId { get; set; }
    }

    public sealed class LoadedAssemblySnapshot
    {
        public LoadedAssemblyIdentity[] Assemblies { get; private set; } = Array.Empty<LoadedAssemblyIdentity>();
        public bool Complete { get; private set; }

        public static LoadedAssemblySnapshot Capture(IEnumerable<Assembly> source, int limit = 2048)
        {
            if (limit < 1 || limit > 2048) throw new ArgumentOutOfRangeException(nameof(limit));
            var identities = new List<LoadedAssemblyIdentity>();
            bool complete = true;
            foreach (var assembly in source)
            {
                // Generated in memory (script compilers, proxies): no file identity and no registered operations, so not evidence.
                if (assembly.IsDynamic) continue;
                try
                {
                    var name = assembly.GetName();
                    var mvid = assembly.ManifestModule.ModuleVersionId;
                    if (string.IsNullOrEmpty(name.Name) || name.Name!.Length > 256 || name.Version == null || mvid == Guid.Empty) { complete = false; continue; }
                    identities.Add(new LoadedAssemblyIdentity { Name = name.Name!, Version = name.Version.ToString(), ModuleVersionId = mvid.ToString("D") });
                }
                catch { complete = false; }
            }
            var distinct = identities.GroupBy(value => value.Name + "\n" + value.Version + "\n" + value.ModuleVersionId)
                .Select(group => group.First()).OrderBy(value => value.Name, StringComparer.Ordinal)
                .ThenBy(value => value.Version, StringComparer.Ordinal).ThenBy(value => value.ModuleVersionId, StringComparer.Ordinal).ToArray();
            return new LoadedAssemblySnapshot { Complete = complete && distinct.Length <= limit, Assemblies = distinct.Take(limit).ToArray() };
        }

        public static LoadedAssemblySnapshot Capture(IEnumerable<AssemblyName> source, int limit = 2048)
        {
            if (limit < 1 || limit > 2048) throw new ArgumentOutOfRangeException(nameof(limit));
            var all = source.ToArray();
            var valid = all.Where(name => !string.IsNullOrEmpty(name.Name) && name.Name!.Length <= 256 && name.Version != null).ToArray();
            var distinct = valid.GroupBy(name => name.Name + "\n" + name.Version)
                .Select(group => group.First()).OrderBy(name => name.Name, StringComparer.Ordinal).ThenBy(name => name.Version).ToArray();
            return new LoadedAssemblySnapshot
            {
                Complete = valid.Length == all.Length && distinct.Length <= limit,
                Assemblies = distinct.Take(limit).Select(name => new LoadedAssemblyIdentity { Name = name.Name!, Version = name.Version!.ToString() }).ToArray(),
            };
        }
    }
}
