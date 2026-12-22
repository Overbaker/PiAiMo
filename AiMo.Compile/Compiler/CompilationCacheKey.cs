// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.Security.Cryptography;
using System.Text;
using AiMo.Compile.Mode;

namespace AiMo.Compile
{
    /// <summary>
    /// 编译缓存键。
    ///
    /// 先前的键是「脚本哈希 + 引用路径是否存在」的**字符串拼接**,有两个洞:
    /// ①不含任何宿主身份 —— 常驻进程里可能返回**为另一个宿主编译的 DLL**,编译通过、装载出错;
    /// ②引用只记 <c>[path]:[File.Exists]</c> —— 换掉一个路径、长度、时间戳都相同的程序集,键不变。
    ///
    /// 这里改成对**长度前缀二进制元组**取 SHA-256:每段先写 Int32 小端长度再写内容,
    /// 于是 <c>("ab","c")</c> 与 <c>("a","bc")</c> 不可能碰撞 —— 字符串拼接则会。
    /// </summary>
    public readonly record struct CompilationCacheKey(string Sha256Hex)
    {
        const string Salt = "aimo-compile-cache-v1";

        public override string ToString() => Sha256Hex;

        public static CompilationCacheKey Create(
            CompilationContext context,
            ScriptComplileMode compileMode,
            IReadOnlyList<CompileCodeUnit> units,
            IReadOnlyList<string> externalReferences,
            CancellationToken cancellationToken = default)
        {
            ArgumentNullException.ThrowIfNull(context);

            using var buffer = new MemoryStream();
            using (var writer = new BinaryWriter(buffer, Encoding.UTF8, leaveOpen: true))
            {
                WriteText(writer, Salt);
                writer.Write((int)compileMode);
                WriteText(writer, context.HostVersion);
                // 宿主代次必须进键:同一段代码、同一份宿主 SDK,给 net48 与 net8 编出的产物**不可互换**,
                // 而两者的 HostAssemblyPaths 有可能完全相同(同一台机上两代 Rhino 的 RhinoCommon 路径不同,
                // 但没有任何东西保证这一点)。少了这一维,换代之后会命中上一代的陈旧产物。
                writer.Write((int)context.HostRuntime);
                writer.Write(context.LangInCN);

                writer.Write(units?.Count ?? 0);
                foreach (CompileCodeUnit unit in units ?? Array.Empty<CompileCodeUnit>())
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    WriteText(writer, unit.FilePath ?? "");
                    WriteBytes(writer, Sha256(Encoding.UTF8.GetBytes(unit.Content ?? "")));
                }

                WriteFileIdentities(writer, context.HostAssemblyPaths, cancellationToken);
                WriteFileIdentities(writer, context.HostCoreAssemblyPaths, cancellationToken);
                WriteFileIdentities(writer, Normalize(externalReferences), cancellationToken);
            }

            return new CompilationCacheKey(ToHex(Sha256(buffer.ToArray())));
        }

        /// <summary>
        /// 文件身份 = 规范路径 + 长度 + **内容哈希**。只记路径与存在与否抓不到
        /// 「换了一个路径、长度、时间戳都相同的程序集」这种情况,而那正是最难查的一类陈旧命中。
        /// </summary>
        static void WriteFileIdentities(
            BinaryWriter writer, IReadOnlyList<string> paths, CancellationToken cancellationToken)
        {
            writer.Write(paths.Count);
            foreach (string path in paths)
            {
                // 每个文件都要整读一遍算 SHA-256。引用集有几十个、每个几 MB 时,
                // 这一段本身就长到值得让取消进来 —— 否则「取消」要等到第一个 Roslyn 阶段才生效。
                cancellationToken.ThrowIfCancellationRequested();
                WriteText(writer, path);
                try
                {
                    var info = new FileInfo(path);
                    if (!info.Exists)
                    {
                        writer.Write(false);
                        continue;
                    }
                    writer.Write(true);
                    writer.Write(info.Length);
                    using FileStream stream = info.OpenRead();
                    using var sha = SHA256.Create();
                    WriteBytes(writer, sha.ComputeHash(stream));
                }
                catch (IOException)
                {
                    // 读不到就当作「缺失」,而不是当作「和上次一样」—— 后者会把一次陈旧命中变成静默错误。
                    writer.Write(false);
                }
                catch (UnauthorizedAccessException)
                {
                    writer.Write(false);
                }
            }
        }

        static IReadOnlyList<string> Normalize(IReadOnlyList<string>? paths)
        {
            if (paths == null || paths.Count == 0) return Array.Empty<string>();

            return paths
                .Where(path => !string.IsNullOrWhiteSpace(path))
                .Select(path => { try { return Path.GetFullPath(path); } catch (ArgumentException) { return path; } })
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .ToArray();
        }

        static void WriteText(BinaryWriter writer, string value) =>
            WriteBytes(writer, Encoding.UTF8.GetBytes(value ?? ""));

        static void WriteBytes(BinaryWriter writer, byte[] value)
        {
            writer.Write(value.Length);
            writer.Write(value);
        }

        static byte[] Sha256(byte[] value)
        {
            using var sha = SHA256.Create();
            return sha.ComputeHash(value);
        }

        static string ToHex(byte[] value) =>
            BitConverter.ToString(value).Replace("-", "").ToLowerInvariant();
    }
}
