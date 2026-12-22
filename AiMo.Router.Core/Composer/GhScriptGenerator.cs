// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace AiMo.Router.Core.Composer
{
    /// <summary>
    /// GH 脚本生成。模板是**内嵌 <c>.cs</c> 资源**(可直接在编辑器里读、可语法高亮),
    /// 这里只做参数绑定 —— 从前是 Python 里一层层拼引号的字符串汤,改一个字符都要数转义。
    /// 生成是确定性的:同一 spec 逐字节产出同一份脚本。
    /// </summary>
    public static class GhScriptGenerator
    {
        /// <summary>
        /// 生成产物一律用 <c>\n</c>,**不用 <see cref="Environment.NewLine"/>** ——
        /// 否则同一份 spec 在 Windows 与 Linux 上产出不同字节,「生成是确定性的」就只在单机成立。
        /// </summary>
        const string Newline = "\n";

        static readonly string[] DefaultUsings =
        {
            "AiMoCore",
            "Grasshopper",
            "Grasshopper.Kernel",
            "System",
            "System.Collections.Generic",
            "System.Globalization",
            "System.Linq",
            "System.Text",
        };

        public static string Component(ComponentSpec spec)
        {
            string usings = string.Join(Newline,
                DefaultUsings.Concat(spec.Using)
                    .Select(x => x.Trim())
                    .Where(x => x.Length > 0)
                    .Distinct(StringComparer.Ordinal)
                    .OrderBy(x => x, StringComparer.Ordinal)
                    .Select(x => $"using {x};"));

            RejectCollidingIdentifiers(spec);

            var body = new List<string>();
            foreach (PortSpec port in spec.Inputs.Concat(spec.Outputs))
            {
                body.Add($"const string {ConstName(port)} = {Literal(port.Name)};");
            }
            if (body.Count > 0) body.Add("");
            foreach (PortSpec port in spec.Inputs)
            {
                body.Add(InputBinding(port));
            }
            if (spec.Inputs.Length > 0) body.Add("");
            body.AddRange(spec.Body.Length > 0 ? spec.Body : new[] { "Result = \"todo\";" });

            return Template("Component.cs")
                .Replace("{{USINGS}}", usings)
                .Replace("{{BODY}}", Indent(body, 8));
        }

        public static string WireApply(ComponentSpec spec)
        {
            if (spec.Wires.Length == 0)
            {
                throw new InvalidDataException("Wire apply requires at least one declared wire.");
            }
            string definitions = string.Join("," + Newline, spec.Wires.Select(wire =>
                $"        new WireDefinition({Literal(wire.SourceInstanceId)}, {Literal(wire.SourceOutput)}, "
                + $"{Literal(wire.TargetInstanceId)}, {Literal(wire.TargetInput)})"));
            return Template("WireApply.cs").Replace("{{WIRE_DEFINITIONS}}", definitions);
        }

        /// <summary>
        /// 端口名互不相同还不够:名字要变成 C# 标识符,而 "foo-bar" 与 "foo bar" 会塌成同一个 <c>FooBarParam</c>。
        /// 不在这里挡住,生成的就是一份重复声明、编译不过的脚本,而 scaffold 还会报 ok。
        /// </summary>
        static void RejectCollidingIdentifiers(ComponentSpec spec)
        {
            var seen = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (PortSpec port in spec.Inputs.Concat(spec.Outputs))
            {
                string identifier = PascalCase(port.Name);
                if (seen.TryGetValue(identifier, out string? first))
                {
                    throw new InvalidDataException(
                        $"Ports '{first}' and '{port.Name}' both generate the identifier '{identifier}'.");
                }
                seen[identifier] = port.Name;
            }
        }

        static string InputBinding(PortSpec port)
        {
            string constName = ConstName(port);
            string valueName = CamelCase(port.Name);
            string hasName = "has" + PascalCase(port.Name);
            return port.Access switch
            {
                PortAccess.List =>
                    $"bool {hasName} = GetList<{port.Type}>({constName}, out {port.Type}[] {valueName});",
                PortAccess.Tree =>
                    $"bool {hasName} = GetTree<{port.Type}>({constName}, out DataTree<{port.Type}> {valueName});",
                _ =>
                    $"bool {hasName} = GetItem<{port.Type}>({constName}, out {port.Type} {valueName});",
            };
        }

        static string ConstName(PortSpec port) => PascalCase(port.Name) + "Param";

        static string PascalCase(string value)
        {
            MatchCollection tokens = Regex.Matches(value, "[A-Za-z0-9]+");
            if (tokens.Count == 0) return "Value";
            var builder = new StringBuilder();
            foreach (Match token in tokens)
            {
                builder.Append(char.ToUpperInvariant(token.Value[0])).Append(token.Value.Substring(1));
            }
            return builder.ToString();
        }

        static string CamelCase(string value)
        {
            string pascal = PascalCase(value);
            return char.ToLowerInvariant(pascal[0]) + pascal.Substring(1);
        }

        static string Literal(string value) => JsonConvert.ToString(value ?? "");

        static string Indent(IEnumerable<string> lines, int spaces)
        {
            string pad = new string(' ', spaces);
            return string.Join(Newline,
                lines.Select(line => string.IsNullOrWhiteSpace(line) ? "" : pad + line));
        }

        static string Template(string name)
        {
            string resource = $"AiMo.Router.Core.Composer.Templates.{name}";
            using Stream? stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)
                ?? throw new InvalidOperationException($"Missing embedded composer template: {resource}");
            using var reader = new StreamReader(stream);
            // 归一到 \n:模板文件的行尾随 checkout 设置变动,而生成必须是确定性的。
            return reader.ReadToEnd().Replace("\r\n", Newline).TrimEnd() + Newline;
        }
    }
}
