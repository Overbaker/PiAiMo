// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Immutable;
using System.Text.RegularExpressions;
using AiMo.Compile.Compilation;
using AiMo.Common.Execution;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace AiMo.Compile.Service;

/// <summary>One diagnostic the worker can act on: position first, then the compiler's own words.</summary>
public sealed record CandidateDiagnostic(int Line, int Column, string Code, string Message, bool IsError);

/// <summary>
/// Outcome of a candidate check. <c>compiled</c> and <c>errors</c> are verdicts; <c>not_run</c> is an honest
/// refusal with a reason, never a verdict in disguise.
/// </summary>
public sealed record CandidateValidation(
    string Validation,
    IReadOnlyList<CandidateDiagnostic> Diagnostics,
    string? Reason,
    IReadOnlyDictionary<string, string> References);

/// <summary>
/// Compiles a candidate against the host reference set, in memory only. The reference directory is
/// the release's own copy of what the host reports through <c>RhinoBridgeInfo.GetRhinoAssemblyLocations</c>:
/// the three required Rhino assemblies plus whatever script base-chain assemblies the release ships.
/// Missing required references make every check <c>not_run</c>; they are never silently substituted.
/// </summary>
public sealed class CandidateCompiler
{
    public static readonly string[] RequiredReferences = ["RhinoCommon.dll", "Rhino.UI.dll", "Eto.dll"];
    /// <summary>
    /// GhCode 候选的额外引用,放在 <see cref="GrasshopperDirectory"/> 子目录里:Rhino lane 只扫顶层,
    /// 所以 CSharpCode 检查看不见 Grasshopper 类型,与宿主一致。缺任何一个,GhCode 就照实 not_run。
    /// </summary>
    public static readonly string[] GrasshopperReferences = ["Grasshopper.dll", "GH_IO.dll", "AiMo.Grasshopper.gha"];
    public const string GrasshopperDirectory = "gh";
    public const int MaxSourceBytes = 262144;

    /// <summary>参数程序模板的占位符(<c>{{aimo:name}}</c>),见 cloud 的 aimo_create_program。</summary>
    static readonly Regex Placeholder = new(@"\{\{aimo:[A-Za-z_][A-Za-z0-9_]*\}\}", RegexOptions.CultureInvariant);

    readonly SkillCompilationService _service = new();
    readonly ImmutableArray<MetadataReference> _references;
    readonly ImmutableArray<MetadataReference> _grasshopperReferences;
    readonly IReadOnlyDictionary<string, string> _versions;
    readonly string? _missing;
    readonly string? _grasshopperMissing;

    public CandidateCompiler(string referenceDirectory)
    {
        var references = new List<MetadataReference>(SkillCompilationReferences.RuntimeCore());
        var versions = new Dictionary<string, string>(StringComparer.Ordinal);
        string? missing = null;
        foreach (string name in RequiredReferences)
        {
            string path = Path.Combine(referenceDirectory, name);
            if (!File.Exists(path)) { missing ??= name; continue; }
            references.Add(MetadataReference.CreateFromFile(path));
            versions[name] = VersionOf(path);
        }
        if (missing is null && Directory.Exists(referenceDirectory))
        {
            // Script base chain (AiMo.Common / AiMo.Core / AiMo.Rhino …) and anything else the release chose to ship.
            // `.rhp` is in the list because AiMo.Rhino — which defines the script base type — really is emitted
            // as a Rhino plugin, not a dll. Roslyn reads metadata by content, so the extension is cosmetic;
            // renaming the file to hide that would only make the release harder to audit.
            foreach (string path in Directory.EnumerateFiles(referenceDirectory)
                         .Where(p => p.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) || p.EndsWith(".rhp", StringComparison.OrdinalIgnoreCase))
                         .OrderBy(p => p, StringComparer.Ordinal))
            {
                string name = Path.GetFileName(path);
                if (RequiredReferences.Contains(name, StringComparer.Ordinal)) continue;
                references.Add(MetadataReference.CreateFromFile(path));
                versions[name] = VersionOf(path);
            }
        }
        _references = references.ToImmutableArray();
        var grasshopper = new List<MetadataReference>(references);
        string? grasshopperMissing = missing;
        foreach (string name in GrasshopperReferences)
        {
            string path = Path.Combine(referenceDirectory, GrasshopperDirectory, name);
            if (!File.Exists(path)) { grasshopperMissing ??= GrasshopperDirectory + "/" + name; continue; }
            grasshopper.Add(MetadataReference.CreateFromFile(path));
            versions[GrasshopperDirectory + "/" + name] = VersionOf(path);
        }
        _grasshopperReferences = grasshopper.ToImmutableArray();
        _versions = versions;
        _missing = missing;
        _grasshopperMissing = grasshopperMissing;
    }

    public IReadOnlyDictionary<string, string> References => _versions;
    public bool Ready => _missing is null;
    /// <summary>这份引用集真能检查的 lane。云端据此决定是否送检,旧 sidecar 不会被误当成懂 GhCode。</summary>
    public IReadOnlyList<string> Lanes => _grasshopperMissing is null ? ["CSharpCode", "GhCode"] : _missing is null ? ["CSharpCode"] : [];

    public CandidateValidation Compile(string source, CancellationToken cancellationToken) =>
        Compile(source, "CSharpCode", cancellationToken);

    public CandidateValidation Compile(string source, string lane, CancellationToken cancellationToken)
    {
        if (_missing is not null) return NotRun("reference_missing:" + _missing);
        ImmutableArray<MetadataReference> references;
        if (lane == "CSharpCode") references = _references;
        else if (lane == "GhCode")
        {
            if (_grasshopperMissing is not null) return NotRun("reference_missing:" + _grasshopperMissing);
            references = _grasshopperReferences;
        }
        else return NotRun("lane_not_supported:" + lane);
        if (System.Text.Encoding.UTF8.GetByteCount(source) > MaxSourceBytes) return NotRun("source_too_large");

        // 参数程序模板在发布时才把占位符物化成值;检查时以 `default` 代之,并丢弃落在占位符所在行的
        // 错误 —— 那些可能只是替换本身造成的(如重载无法从 default 推断),不是候选的错。
        var placeholderLines = new HashSet<int>();
        string prepared = Placeholder.Replace(source, match =>
        {
            placeholderLines.Add(1 + source.AsSpan(0, match.Index).Count('\n'));
            return "default";
        });
        CompilationArtifact artifact;
        try
        {
            // Emit goes to a MemoryStream inside the service; nothing reaches disk and nothing is loaded.
            artifact = _service.Compile(prepared, references, "candidate", cancellationToken);
        }
        catch (OperationCanceledException) { return NotRun("cancelled"); }
        var parsed = Parse(artifact.Diagnostics);
        var diagnostics = parsed.Where(d => !(d.IsError && placeholderLines.Contains(d.Line))).ToList();
        if (lane == "CSharpCode")
            diagnostics = diagnostics.Select(d => d.IsError && GhLaneDiagnostic.IsMissingGhType(d.Code, d.Message)
                ? d with { Code = GhLaneDiagnostic.Code, Message = GhLaneDiagnostic.Message + " " + d.Message }
                : d).ToList();
        bool succeeded = diagnostics.All(d => !d.IsError) && (artifact.Succeeded || diagnostics.Count < parsed.Count);
        return new CandidateValidation(succeeded ? "compiled" : "errors", diagnostics, null, _versions);
    }

    CandidateValidation NotRun(string reason) => new("not_run", Array.Empty<CandidateDiagnostic>(), reason, _versions);

    /// <summary>Roslyn's <c>Diagnostic.ToString()</c> is "path(line,col): severity CSxxxx: message"; keep it recoverable.</summary>
    static List<CandidateDiagnostic> Parse(IEnumerable<string> lines)
    {
        var result = new List<CandidateDiagnostic>();
        foreach (string line in lines)
        {
            int open = line.IndexOf('(');
            int close = open >= 0 ? line.IndexOf(')', open) : -1;
            int line0 = 0, column0 = 0;
            if (open >= 0 && close > open)
            {
                string[] parts = line[(open + 1)..close].Split(',');
                if (parts.Length == 2) { int.TryParse(parts[0], out line0); int.TryParse(parts[1], out column0); }
            }
            string rest = close >= 0 ? line[(close + 1)..].TrimStart(':', ' ') : line;
            bool isError = rest.StartsWith("error", StringComparison.OrdinalIgnoreCase);
            int codeStart = rest.IndexOf("CS", StringComparison.Ordinal);
            int codeEnd = codeStart >= 0 ? rest.IndexOf(':', codeStart) : -1;
            string code = codeStart >= 0 && codeEnd > codeStart ? rest[codeStart..codeEnd] : "";
            string message = codeEnd >= 0 ? rest[(codeEnd + 1)..].Trim() : rest;
            if (result.Count < 64) result.Add(new CandidateDiagnostic(line0, column0, code, message, isError));
        }
        return result;
    }

    static string VersionOf(string path)
    {
        try { return System.Diagnostics.FileVersionInfo.GetVersionInfo(path).FileVersion ?? "unknown"; }
        catch { return "unknown"; }
    }
}
