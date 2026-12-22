// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.Json;
using AiMo.GhArchive;

namespace AiMo.Compile.Service;

/// <summary>
/// One-shot archive fact reader for the Cloud module service. Exit codes: 0 facts written,
/// 2 usage, 3 unreadable/unsupported archive (the caller keeps the definition unverified), 4 too large.
/// Output is facts only: no file paths, no geometry, no host state.
/// </summary>
static class GhInterfaceMode
{
    public static int Run(string[] args)
    {
        string? format = null;
        for (int i = 1; i < args.Length; i++)
            if (args[i] == "--format" && i + 1 < args.Length) format = args[++i];
        if (format is not ("gh" or "ghx")) { Console.Error.WriteLine("usage: --gh-interface --format gh|ghx"); return 2; }

        byte[] bytes;
        using (var input = Console.OpenStandardInput())
        using (var buffer = new MemoryStream())
        {
            var chunk = new byte[81920];
            int read;
            while ((read = input.Read(chunk, 0, chunk.Length)) > 0)
            {
                if (buffer.Length + read > GhDefinitionInterface.MaxBytes) { Console.Error.WriteLine("definition_too_large"); return 4; }
                buffer.Write(chunk, 0, read);
            }
            bytes = buffer.ToArray();
        }

        GhDefinitionFacts facts;
        try { facts = GhDefinitionInterface.Read(bytes, format == "ghx" ? GhArchiveFormat.Xml : GhArchiveFormat.Binary); }
        catch (InvalidDataException) { Console.Error.WriteLine("definition_unreadable"); return 3; }

        using var output = Console.OpenStandardOutput();
        JsonSerializer.Serialize(output, facts, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
        return 0;
    }
}
