// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using AiMo.Common.Operations;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// The registered host catalogs as the hosts publish them: loads the built net8 plugins by reflection and asks each
    /// catalog to describe itself. Precondition (as for <c>MultiTargetGuardTests</c>): both host projects are built
    /// (<c>dotnet build AiMo.Rhino -p:EnableWindowsTargeting=true</c>, likewise AiMo.Grasshopper).
    /// </summary>
    public static class LiveHostCatalogs
    {
        static readonly (string File, string Type)[] Hosts =
        {
            ("AiMo.Rhino.rhp", "AiMo.Rhino.Operations.RhinoOperations"),
            ("AiMo.Grasshopper.gha", "AiMo.Grasshopper.Operations.GhOperations"),
        };

        public static string OutputDirectory => Path.Combine(RepoLayout.DirectoryOf(RepoProject.Output), "net8");

        public static IReadOnlyList<CapabilityCatalog> Load()
        {
            string output = OutputDirectory;
            string home = Environment.GetEnvironmentVariable("HOME") ?? Environment.GetEnvironmentVariable("USERPROFILE") ?? "";
            string[] probe =
            {
                output,
                Path.Combine(home, ".nuget", "packages", "rhinocommon", "8.0.23304.9001", "lib", "net48"),
                Path.Combine(home, ".nuget", "packages", "grasshopper", "8.0.23304.9001", "lib", "net48"),
            };
            Assembly? Resolve(object? sender, ResolveEventArgs e)
            {
                string name = new AssemblyName(e.Name).Name ?? "";
                foreach (string directory in probe)
                    foreach (string extension in new[] { ".dll", ".rhp", ".gha" })
                    {
                        string candidate = Path.Combine(directory, name + extension);
                        if (File.Exists(candidate)) return Assembly.LoadFrom(candidate);
                    }
                return null;
            }

            AppDomain.CurrentDomain.AssemblyResolve += Resolve;
            try
            {
                var catalogs = new List<CapabilityCatalog>();
                foreach ((string file, string type) in Hosts)
                {
                    string path = Path.Combine(output, file);
                    if (!File.Exists(path))
                        throw new InvalidOperationException($"No host build at {path}; build AiMo.Rhino and AiMo.Grasshopper first.");
                    Type owner = Assembly.LoadFrom(path).GetType(type, throwOnError: true)!;
                    object catalog = owner.GetProperty("Catalog", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)!.GetValue(null)!;
                    catalogs.Add((CapabilityCatalog)catalog.GetType().GetMethod("Describe")!.Invoke(catalog, null)!);
                }
                return catalogs;
            }
            finally
            {
                AppDomain.CurrentDomain.AssemblyResolve -= Resolve;
            }
        }

        public static IReadOnlyList<OperationDescriptor> Operations() => Load().SelectMany(c => c.Operations).ToArray();
    }
}
