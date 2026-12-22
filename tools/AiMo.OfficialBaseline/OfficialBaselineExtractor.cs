// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace AiMo.OfficialBaseline
{
    /// <summary>One C# source file, addressed by its path relative to the upstream repository root (forward slashes).</summary>
    public sealed record SourceFile(string Path, string Text);

    /// <summary>Where the scanned source came from. Written verbatim into the baseline.</summary>
    public sealed record UpstreamInfo(string Repository, string Commit, string Committed, string? Note = null);

    /// <summary>
    /// Extracts the tool surface of McNeel's RhinoMCP from its C# source: every method carrying
    /// <c>[McpServerTool("name", title, readOnly, destructive)]</c> under the tool root, with its parameters
    /// (name, C# type, JSON type, nullability, required-ness, default, <c>[Description]</c>, and the fields of a
    /// record-typed parameter) and its result surface (the shapes its return statements serialize).
    ///
    /// Syntax only. The upstream project cannot be compiled here (RhinoCommon, Grasshopper, GH2), so types are
    /// resolved by name against the record and class declarations of the scanned files. Whatever cannot be
    /// resolved is written as <c>unresolved</c> with the expression text, never guessed.
    ///
    /// Stability contract (host-integration 11.2, spec "抽取器输出稳定"): the output is a pure function of the
    /// file set's paths and texts. Files are processed in ordinal path order, tools are sorted by name,
    /// parameters and fields keep declaration order, alternative result shapes are de-duplicated and sorted by
    /// their canonical text, and the JSON is written with "\n" newlines and a trailing newline.
    /// </summary>
    public static class OfficialBaselineExtractor
    {
        public const string Format = "aimo.official-rhinomcp-baseline/1";
        public const string ToolRoot = "rhino/plugin/Tools/";
        public const string TypeRoot = "rhino/plugin/";

        /// <summary>Parameters the MCP host injects; they are not part of the caller-visible surface.</summary>
        static readonly HashSet<string> HostInjected = new(StringComparer.Ordinal)
        {
            "RhinoDoc", "CancellationToken", "IProgress", "McpServer", "IMcpServer", "RequestContext", "IServiceProvider",
        };

        public static string Extract(IEnumerable<SourceFile> files, UpstreamInfo upstream)
        {
            SourceFile[] ordered = files
                .Where(f => f.Path.EndsWith(".cs", StringComparison.Ordinal))
                .Select(f => f with { Path = f.Path.Replace('\\', '/'), Text = NormalizeNewlines(f.Text) })
                .OrderBy(f => f.Path, StringComparer.Ordinal)
                .ToArray();

            var parsed = ordered
                .Where(f => f.Path.StartsWith(TypeRoot, StringComparison.Ordinal))
                .Select(f => (File: f, Root: CSharpSyntaxTree.ParseText(f.Text, new CSharpParseOptions(LanguageVersion.Preview), f.Path).GetCompilationUnitRoot()))
                .ToArray();

            var types = new TypeIndex(parsed.Select(p => (p.File.Path, p.Root)));
            var tools = new List<ToolEntry>();
            foreach ((SourceFile file, CompilationUnitSyntax root) in parsed)
            {
                if (!file.Path.StartsWith(ToolRoot, StringComparison.Ordinal)) continue;
                foreach (MethodDeclarationSyntax method in root.DescendantNodes().OfType<MethodDeclarationSyntax>())
                {
                    AttributeSyntax? tool = FindAttribute(method.AttributeLists, "McpServerTool");
                    if (tool == null) continue;
                    tools.Add(ReadTool(file.Path, method, tool, types));
                }
            }

            string[] duplicates = tools.GroupBy(t => t.Name, StringComparer.Ordinal).Where(g => g.Count() > 1).Select(g => g.Key).ToArray();
            if (duplicates.Length > 0)
                throw new InvalidOperationException("Duplicate upstream tool names: " + string.Join(", ", duplicates));

            return Write(upstream, tools.OrderBy(t => t.Name, StringComparer.Ordinal).ToArray());
        }

        /// <summary>Reads <c>rhino/plugin/**/*.cs</c> under <paramref name="repositoryRoot"/> (other files are ignored).</summary>
        public static IReadOnlyList<SourceFile> ReadSources(string repositoryRoot)
        {
            string plugin = Path.Combine(repositoryRoot, "rhino", "plugin");
            return Directory.EnumerateFiles(plugin, "*.cs", SearchOption.AllDirectories)
                .Where(p => !IsBuildOutput(Path.GetRelativePath(repositoryRoot, p)))
                .Select(p => new SourceFile(Path.GetRelativePath(repositoryRoot, p).Replace('\\', '/'), NormalizeNewlines(File.ReadAllText(p))))
                .OrderBy(f => f.Path, StringComparer.Ordinal)
                .ToArray();
        }

        public static string Sha256Hex(string text)
        {
            using SHA256 sha = SHA256.Create();
            return Convert.ToHexString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
        }

        static bool IsBuildOutput(string relative)
        {
            string[] parts = relative.Replace('\\', '/').Split('/');
            return parts.Contains("bin") || parts.Contains("obj");
        }

        /// <summary>Git checkouts on Windows may carry CRLF; the baseline must not depend on that.</summary>
        static string NormalizeNewlines(string text) => text.Replace("\r\n", "\n");

        // ---------------------------------------------------------------- tools

        sealed record ToolEntry(
            string Name, string? Title, bool ReadOnly, bool Destructive, string? Description,
            string Source, string Method, string ReturnType, string[] HostParameters,
            IReadOnlyList<ParameterEntry> Parameters, IReadOnlyList<Shape> Results);

        sealed record ParameterEntry(
            string Name, string Type, string JsonType, bool Nullable, bool Required, string? Default,
            string? Description, string? ItemJsonType, IReadOnlyList<ParameterEntry>? Fields);

        static ToolEntry ReadTool(string path, MethodDeclarationSyntax method, AttributeSyntax attribute, TypeIndex types)
        {
            AttributeArgumentSyntax[] args = attribute.ArgumentList?.Arguments.ToArray() ?? Array.Empty<AttributeArgumentSyntax>();
            string name = StringValue(Argument(args, 0, "name"))
                ?? throw new InvalidOperationException($"{path}: [McpServerTool] without a literal name on {method.Identifier.Text}.");
            string? title = StringValue(Argument(args, 1, "title"));
            bool readOnly = BoolValue(Argument(args, 2, "readOnly"));
            bool destructive = BoolValue(Argument(args, 3, "destructive"));

            var hostParameters = new List<string>();
            var parameters = new List<ParameterEntry>();
            foreach (ParameterSyntax parameter in method.ParameterList.Parameters)
            {
                string typeText = TypeText(parameter.Type);
                if (HostInjected.Contains(BareTypeName(typeText)))
                {
                    hostParameters.Add(BareTypeName(typeText));
                    continue;
                }
                parameters.Add(ReadParameter(parameter, typeText, method, types));
            }

            var context = new MethodContext(method, types, 0, ImmutableStack.Empty);
            IReadOnlyList<Shape> results = Distinct(ResultShapes(method, context));

            return new ToolEntry(
                name, title, readOnly, destructive,
                DescriptionOf(method.AttributeLists),
                path, method.Identifier.Text, TypeText(method.ReturnType),
                hostParameters.ToArray(), parameters, results);
        }

        static ParameterEntry ReadParameter(ParameterSyntax parameter, string typeText, SyntaxNode scope, TypeIndex types)
        {
            (string jsonType, bool nullable, string? itemJson, RecordDecl? record) = ClassifyType(typeText, scope, types);
            string? @default = parameter.Default == null ? null : Normalize(parameter.Default.Value.ToString());
            IReadOnlyList<ParameterEntry>? fields = record?.Parameters
                .Select(p => ReadParameter(p, TypeText(p.Type), record.Declaration, types))
                .ToArray();
            return new ParameterEntry(
                parameter.Identifier.Text, typeText, jsonType, nullable,
                Required: parameter.Default == null,
                @default, DescriptionOf(parameter.AttributeLists), itemJson, fields);
        }

        // ---------------------------------------------------------------- result shapes

        /// <summary>
        /// A result shape. <c>text</c>: a plain string the model reads. <c>object</c>: a JSON object (fields in
        /// declaration order; <c>type</c> is the declared record/class name when there is one). <c>array</c>,
        /// <c>scalar</c>, <c>image</c>, <c>content</c> (a list of MCP content blocks), and <c>unresolved</c>
        /// (with the source expression) complete the set.
        /// </summary>
        public sealed class Shape
        {
            public string Kind { get; init; } = "";
            public string? Type { get; init; }
            public string? JsonType { get; init; }
            public string? Expression { get; init; }
            public IReadOnlyList<FieldShape>? Fields { get; init; }
            public IReadOnlyList<Shape>? Alternatives { get; init; }
            public Shape? Items { get; init; }
            public IReadOnlyList<Shape>? Blocks { get; init; }
            public bool Recursive { get; init; }

            public static Shape Text() => new() { Kind = "text" };
            public static Shape Scalar(string jsonType, string? type = null) => new() { Kind = "scalar", JsonType = jsonType, Type = type };
            public static Shape Unresolved(string expression) => new() { Kind = "unresolved", Expression = Normalize(expression) };
            public static Shape Array(Shape items) => new() { Kind = "array", Items = items };

            public string Canonical() => JsonSerializer.Serialize(ToJson(this));
        }

        public sealed record FieldShape(string Name, bool Nullable, Shape Value);

        sealed class ImmutableStack
        {
            public static readonly ImmutableStack Empty = new(null, null);
            readonly string? head;
            readonly ImmutableStack? tail;
            ImmutableStack(string? head, ImmutableStack? tail) { this.head = head; this.tail = tail; }
            public ImmutableStack Push(string item) => new(item, this);
            public bool Contains(string item)
            {
                for (ImmutableStack? s = this; s != null && s.head != null; s = s.tail)
                    if (s.head == item) return true;
                return false;
            }
        }

        sealed record MethodContext(BaseMethodDeclarationSyntax Method, TypeIndex Types, int Depth, ImmutableStack Visiting)
        {
            public MethodContext Next() => this with { Depth = Depth + 1 };
        }

        const int MaxDepth = 8;

        static IEnumerable<Shape> ResultShapes(BaseMethodDeclarationSyntax method, MethodContext context)
        {
            IEnumerable<ExpressionSyntax> returned = method.ExpressionBody != null
                ? new[] { method.ExpressionBody.Expression }
                : method.Body == null
                    ? Array.Empty<ExpressionSyntax>()
                    : method.Body.DescendantNodes(n => !IsNestedFunction(n))
                        .OfType<ReturnStatementSyntax>()
                        .Where(r => r.Expression != null)
                        .Select(r => r.Expression!);
            foreach (ExpressionSyntax expression in returned)
                foreach (Shape shape in Infer(expression, context))
                    yield return shape;
        }

        static bool IsNestedFunction(SyntaxNode node) =>
            node is LambdaExpressionSyntax or AnonymousMethodExpressionSyntax or LocalFunctionStatementSyntax;

        /// <summary>All shapes <paramref name="expression"/> may evaluate to, as the tool's caller would see them.</summary>
        static IEnumerable<Shape> Infer(ExpressionSyntax expression, MethodContext context)
        {
            if (context.Depth > MaxDepth) return new[] { Shape.Unresolved(expression.ToString()) };

            switch (expression)
            {
                case ParenthesizedExpressionSyntax p:
                    return Infer(p.Expression, context);
                case AwaitExpressionSyntax a:
                    return Infer(a.Expression, context);
                case CastExpressionSyntax c:
                    return Infer(c.Expression, context);
                case LiteralExpressionSyntax l when l.IsKind(SyntaxKind.StringLiteralExpression):
                case InterpolatedStringExpressionSyntax:
                    return new[] { Shape.Text() };
                case LiteralExpressionSyntax l when l.IsKind(SyntaxKind.NullLiteralExpression):
                    return new[] { Shape.Scalar("null") };
                case LiteralExpressionSyntax l when l.IsKind(SyntaxKind.TrueLiteralExpression) || l.IsKind(SyntaxKind.FalseLiteralExpression):
                    return new[] { Shape.Scalar("boolean") };
                case LiteralExpressionSyntax l when l.IsKind(SyntaxKind.NumericLiteralExpression):
                    return new[] { Shape.Scalar(l.Token.Value is int or long or short or byte or uint or ulong ? "integer" : "number") };
                case BinaryExpressionSyntax b when b.IsKind(SyntaxKind.AddExpression) && (IsStringy(b.Left) || IsStringy(b.Right)):
                    return new[] { Shape.Text() };
                case ConditionalExpressionSyntax c:
                    return Infer(c.WhenTrue, context).Concat(Infer(c.WhenFalse, context));
                case SwitchExpressionSyntax s:
                    return s.Arms.Where(a => a.Expression is not ThrowExpressionSyntax).SelectMany(a => Infer(a.Expression, context));
                case AnonymousObjectCreationExpressionSyntax anonymous:
                    return new[] { AnonymousShape(anonymous, context) };
                case BaseObjectCreationExpressionSyntax creation:
                    return new[] { CreationShape(creation, context) };
                case CollectionExpressionSyntax collection:
                    return new[] { CollectionShape(collection, context) };
                case ImplicitArrayCreationExpressionSyntax implicitArray:
                    return new[] { Shape.Array(Merge(implicitArray.Initializer.Expressions.SelectMany(e => Infer(e, context)))) };
                case ArrayCreationExpressionSyntax array:
                    return new[] { TypeShape(TypeText(array.Type), context.Method, context) };
                case IdentifierNameSyntax identifier:
                    return IdentifierShapes(identifier, context);
                case InvocationExpressionSyntax invocation:
                    return InvocationShapes(invocation, context);
                case MemberAccessExpressionSyntax member when member.Name.Identifier.Text is "Length" or "Count":
                    return new[] { Shape.Scalar("integer") };
                case MemberAccessExpressionSyntax member when member.ToString() is "string.Empty" or "String.Empty":
                    return new[] { Shape.Scalar("string") };
                // An exception's message returned as the tool result: the model reads it as text.
                case MemberAccessExpressionSyntax member when member.Name.Identifier.Text == "Message" && member.Expression is IdentifierNameSyntax:
                    return new[] { Shape.Text() };
                // `a ?? b`: b is the fallback of a's type, and b is usually the resolvable side.
                case BinaryExpressionSyntax b when b.IsKind(SyntaxKind.CoalesceExpression):
                    return Infer(b.Right, context);
                default:
                    return new[] { Shape.Unresolved(expression.ToString()) };
            }
        }

        static bool IsStringy(ExpressionSyntax e) =>
            e is InterpolatedStringExpressionSyntax
            || (e is LiteralExpressionSyntax l && l.IsKind(SyntaxKind.StringLiteralExpression))
            || (e is BinaryExpressionSyntax b && b.IsKind(SyntaxKind.AddExpression) && (IsStringy(b.Left) || IsStringy(b.Right)));

        static Shape AnonymousShape(AnonymousObjectCreationExpressionSyntax anonymous, MethodContext context)
        {
            var fields = new List<FieldShape>();
            foreach (AnonymousObjectMemberDeclaratorSyntax member in anonymous.Initializers)
            {
                string name = member.NameEquals?.Name.Identifier.Text ?? member.Expression switch
                {
                    IdentifierNameSyntax id => id.Identifier.Text,
                    MemberAccessExpressionSyntax m => m.Name.Identifier.Text,
                    _ => member.Expression.ToString(),
                };
                Shape[] values = Infer(member.Expression, context.Next()).ToArray();
                fields.Add(new FieldShape(name, values.Any(IsNull), Merge(values)));
            }
            return new Shape { Kind = "object", Fields = fields };
        }

        static Shape CreationShape(BaseObjectCreationExpressionSyntax creation, MethodContext context)
        {
            string? typeText = creation switch
            {
                ObjectCreationExpressionSyntax explicitType => TypeText(explicitType.Type),
                ImplicitObjectCreationExpressionSyntax implicitType => TargetTypeOf(implicitType, context),
                _ => null,
            };
            return typeText == null ? Shape.Unresolved(creation.ToString()) : TypeShape(typeText, context.Method, context);
        }

        /// <summary>The declared type a target-typed <c>new(...)</c> is converted to, when it is a local's declared type.</summary>
        static string? TargetTypeOf(ImplicitObjectCreationExpressionSyntax creation, MethodContext context) =>
            creation.Parent is EqualsValueClauseSyntax { Parent: VariableDeclaratorSyntax { Parent: VariableDeclarationSyntax declaration } }
            && !declaration.Type.IsVar
                ? TypeText(declaration.Type)
                : context.Method is MethodDeclarationSyntax m && creation.Parent is ReturnStatementSyntax or ArrowExpressionClauseSyntax
                    ? TypeText(m.ReturnType)
                    : null;

        static Shape CollectionShape(CollectionExpressionSyntax collection, MethodContext context)
        {
            // An MCP content-block list ([ContentBlock.CreateText(...), ContentBlock.CreateImage(...)]) is a result
            // form of its own; anything else is an array.
            ExpressionSyntax[] elements = collection.Elements.OfType<ExpressionElementSyntax>().Select(e => e.Expression).ToArray();
            if (elements.Length > 0 && elements.All(e => e is InvocationExpressionSyntax i && CalleeName(i) is "ContentBlock.CreateText" or "ContentBlock.CreateImage"))
            {
                return new Shape { Kind = "content", Blocks = elements.Select(e => Merge(Infer(e, context))).ToArray() };
            }
            return Shape.Array(Merge(elements.SelectMany(e => Infer(e, context))));
        }

        static IEnumerable<Shape> IdentifierShapes(IdentifierNameSyntax identifier, MethodContext context)
        {
            string name = identifier.Identifier.Text;
            // A parameter of the enclosing method: its declared type is the answer.
            ParameterSyntax? parameter = context.Method.ParameterList.Parameters.FirstOrDefault(p => p.Identifier.Text == name);
            if (parameter?.Type != null) return new[] { TypeShape(TypeText(parameter.Type), context.Method, context) };

            // A local: its declared type, else the shape of its initializer.
            VariableDeclaratorSyntax? declarator = context.Method.DescendantNodes()
                .OfType<VariableDeclaratorSyntax>()
                .FirstOrDefault(d => d.Identifier.Text == name);
            if (declarator?.Parent is VariableDeclarationSyntax declaration)
            {
                if (!declaration.Type.IsVar) return new[] { TypeShape(TypeText(declaration.Type), context.Method, context) };
                if (declarator.Initializer != null) return Infer(declarator.Initializer.Value, context.Next());
            }
            return new[] { Shape.Unresolved(identifier.ToString()) };
        }

        static IEnumerable<Shape> InvocationShapes(InvocationExpressionSyntax invocation, MethodContext context)
        {
            string callee = CalleeName(invocation);
            ExpressionSyntax[] arguments = invocation.ArgumentList.Arguments.Select(a => a.Expression).ToArray();
            switch (callee)
            {
                case "JsonSerializer.Serialize" when arguments.Length > 0:
                    return Infer(arguments[0], context.Next());
                case "ContentBlock.CreateText" when arguments.Length > 0:
                    return Infer(arguments[0], context.Next());
                case "ContentBlock.CreateImage":
                    return new[] { new Shape { Kind = "image" } };
                case "string.Concat" or "string.Join" or "string.Format" or "String.Concat" or "String.Join" or "String.Format":
                    return new[] { Shape.Text() };
            }

            if (invocation.Expression is MemberAccessExpressionSyntax member)
            {
                string method = member.Name.Identifier.Text;
                if (method is "ToString") return new[] { Shape.Scalar("string") };
                if (method is "ToArray" or "ToList" && member.Expression is InvocationExpressionSyntax inner
                    && inner.Expression is MemberAccessExpressionSyntax { Name.Identifier.Text: "Select" }
                    && inner.ArgumentList.Arguments.FirstOrDefault()?.Expression is LambdaExpressionSyntax { ExpressionBody: { } body })
                {
                    return new[] { Shape.Array(Merge(Infer(body, context.Next()))) };
                }
                if (method is "ToArray" or "ToList")
                {
                    return Infer(member.Expression, context.Next()).Select(s => s.Kind == "array" ? s : Shape.Unresolved(invocation.ToString()));
                }
            }

            // A method declared in the scanned source: its declared return type if informative, else its returns.
            BaseMethodDeclarationSyntax? target = context.Types.FindMethod(invocation, context.Method);
            if (target is MethodDeclarationSyntax declared)
            {
                string key = context.Types.KeyOf(declared);
                if (context.Visiting.Contains(key)) return new[] { new Shape { Kind = "unresolved", Expression = Normalize(invocation.ToString()), Recursive = true } };
                string returnType = UnwrapTask(TypeText(declared.ReturnType));
                if (returnType is not ("string" or "object" or "void" or "IEnumerable<ContentBlock>"))
                    return new[] { TypeShape(returnType, declared, context) };
                var nested = new MethodContext(declared, context.Types, context.Depth + 1, context.Visiting.Push(key));
                return ResultShapes(declared, nested);
            }
            return new[] { Shape.Unresolved(invocation.ToString()) };
        }

        static string UnwrapTask(string typeText)
        {
            if (typeText.StartsWith("Task<", StringComparison.Ordinal) && typeText.EndsWith(">", StringComparison.Ordinal))
                return typeText.Substring(5, typeText.Length - 6);
            if (typeText.StartsWith("ValueTask<", StringComparison.Ordinal) && typeText.EndsWith(">", StringComparison.Ordinal))
                return typeText.Substring(10, typeText.Length - 11);
            return typeText;
        }

        static string CalleeName(InvocationExpressionSyntax invocation) => invocation.Expression switch
        {
            MemberAccessExpressionSyntax m => m.Expression.ToString() + "." + m.Name.Identifier.Text,
            IdentifierNameSyntax id => id.Identifier.Text,
            GenericNameSyntax g => g.Identifier.Text,
            _ => invocation.Expression.ToString(),
        };

        /// <summary>The JSON shape a value of the C# type <paramref name="typeText"/> serializes to.</summary>
        static Shape TypeShape(string typeText, SyntaxNode scope, MethodContext context)
        {
            string text = typeText.EndsWith("?", StringComparison.Ordinal) ? typeText[..^1] : typeText;
            string? element = ElementType(text);
            if (element != null) return Shape.Array(TypeShape(element, scope, context));

            string primitive = PrimitiveJsonType(text);
            if (primitive != "object") return Shape.Scalar(primitive, primitive == "string" && text != "string" ? text : null);

            RecordDecl? record = context.Types.FindRecord(text, scope);
            if (record == null)
            {
                ClassDecl? cls = context.Types.FindClass(text, scope);
                if (cls == null) return new Shape { Kind = "object", Type = text };
                string classKey = "class:" + cls.Key;
                if (context.Visiting.Contains(classKey) || context.Depth > MaxDepth) return new Shape { Kind = "object", Type = text, Recursive = true };
                MethodContext inClass = context with { Depth = context.Depth + 1, Visiting = context.Visiting.Push(classKey) };
                return new Shape
                {
                    Kind = "object",
                    Type = cls.Declaration.Identifier.Text,
                    Fields = cls.Properties.Select(p =>
                    {
                        Shape value = TypeShape(TypeText(p.Type), cls.Declaration, inClass);
                        return new FieldShape(p.Identifier.Text, TypeText(p.Type).EndsWith("?", StringComparison.Ordinal), value);
                    }).ToArray(),
                };
            }

            string key = "record:" + record.Key;
            if (context.Visiting.Contains(key) || context.Depth > MaxDepth) return new Shape { Kind = "object", Type = record.Name, Recursive = true };
            MethodContext inner = context with { Depth = context.Depth + 1, Visiting = context.Visiting.Push(key) };
            return new Shape
            {
                Kind = "object",
                Type = record.Name,
                Fields = record.Parameters.Select(p =>
                {
                    string fieldType = TypeText(p.Type);
                    return new FieldShape(p.Identifier.Text, fieldType.EndsWith("?", StringComparison.Ordinal), TypeShape(fieldType, record.Declaration, inner));
                }).ToArray(),
            };
        }

        static Shape Merge(IEnumerable<Shape> shapes)
        {
            IReadOnlyList<Shape> distinct = Distinct(shapes.Where(s => !IsNull(s)));
            return distinct.Count switch
            {
                0 => Shape.Scalar("null"),
                1 => distinct[0],
                _ => new Shape { Kind = "oneOf", Alternatives = distinct },
            };
        }

        static bool IsNull(Shape shape) => shape.Kind == "scalar" && shape.JsonType == "null";

        static IReadOnlyList<Shape> Distinct(IEnumerable<Shape> shapes) =>
            shapes.GroupBy(s => s.Canonical(), StringComparer.Ordinal)
                .OrderBy(g => g.Key, StringComparer.Ordinal)
                .Select(g => g.First())
                .ToArray();

        // ---------------------------------------------------------------- types

        sealed class RecordDecl
        {
            public RecordDecl(string key, string name, TypeDeclarationSyntax declaration, IReadOnlyList<ParameterSyntax> parameters)
            { Key = key; Name = name; Declaration = declaration; Parameters = parameters; }
            public string Key { get; }
            public string Name { get; }
            public TypeDeclarationSyntax Declaration { get; }
            public IReadOnlyList<ParameterSyntax> Parameters { get; }
        }

        sealed class ClassDecl
        {
            public ClassDecl(string key, TypeDeclarationSyntax declaration)
            {
                Key = key;
                Declaration = declaration;
                Properties = declaration.Members.OfType<PropertyDeclarationSyntax>()
                    .Where(p => p.Modifiers.Any(m => m.IsKind(SyntaxKind.PublicKeyword)) && !p.Modifiers.Any(m => m.IsKind(SyntaxKind.StaticKeyword)))
                    .ToArray();
            }
            public string Key { get; }
            public TypeDeclarationSyntax Declaration { get; }
            public IReadOnlyList<PropertyDeclarationSyntax> Properties { get; }
        }

        sealed class TypeIndex
        {
            readonly List<(string File, RecordDecl Record)> records = new();
            readonly List<(string File, ClassDecl Class)> classes = new();
            readonly List<(string File, MethodDeclarationSyntax Method)> methods = new();
            readonly Dictionary<SyntaxTree, string> files = new();

            public TypeIndex(IEnumerable<(string Path, CompilationUnitSyntax Root)> roots)
            {
                foreach ((string path, CompilationUnitSyntax root) in roots)
                {
                    files[root.SyntaxTree] = path;
                    foreach (TypeDeclarationSyntax type in root.DescendantNodes().OfType<TypeDeclarationSyntax>())
                    {
                        string key = path + "#" + QualifiedName(type);
                        if (type is RecordDeclarationSyntax record && record.ParameterList != null)
                            records.Add((path, new RecordDecl(key, record.Identifier.Text, record, record.ParameterList.Parameters.ToArray())));
                        else if (type is ClassDeclarationSyntax && !type.Modifiers.Any(m => m.IsKind(SyntaxKind.StaticKeyword)))
                            classes.Add((path, new ClassDecl(key, type)));
                    }
                    foreach (MethodDeclarationSyntax method in root.DescendantNodes().OfType<MethodDeclarationSyntax>())
                        methods.Add((path, method));
                }
            }

            public string KeyOf(MethodDeclarationSyntax method) =>
                files[method.SyntaxTree] + "#" + (method.Parent is TypeDeclarationSyntax t ? QualifiedName(t) : "") + "." + method.Identifier.Text
                + "(" + method.ParameterList.Parameters.Count + ")";

            static string QualifiedName(TypeDeclarationSyntax type)
            {
                var parts = new List<string>();
                for (SyntaxNode? n = type; n != null; n = n.Parent)
                    if (n is TypeDeclarationSyntax t) parts.Insert(0, t.Identifier.Text);
                return string.Join(".", parts);
            }

            /// <summary>By name, nearest first: the enclosing types of <paramref name="scope"/>, then its file, then a unique match anywhere.</summary>
            public RecordDecl? FindRecord(string typeText, SyntaxNode scope) =>
                Nearest(records, r => r.Name, r => r.Declaration, typeText, scope);

            public ClassDecl? FindClass(string typeText, SyntaxNode scope) =>
                Nearest(classes, c => c.Declaration.Identifier.Text, c => c.Declaration, typeText, scope);

            T? Nearest<T>(List<(string File, T Item)> all, Func<T, string> nameOf, Func<T, SyntaxNode> nodeOf, string typeText, SyntaxNode scope) where T : class
            {
                string[] qualified = typeText.Split('.');
                string name = qualified[^1];
                (string File, T Item)[] candidates = all.Where(x => nameOf(x.Item) == name).ToArray();
                if (qualified.Length > 1)
                {
                    candidates = candidates.Where(x => nodeOf(x.Item).Parent is TypeDeclarationSyntax owner && owner.Identifier.Text == qualified[^2]).ToArray();
                }
                if (candidates.Length == 0) return null;
                for (SyntaxNode? n = scope; n != null; n = n.Parent)
                {
                    if (n is not TypeDeclarationSyntax enclosing) continue;
                    T? inside = candidates.Select(c => c.Item).FirstOrDefault(c => nodeOf(c).Parent == enclosing);
                    if (inside != null) return inside;
                }
                string file = files[scope.SyntaxTree];
                (string File, T Item)[] sameFile = candidates.Where(c => c.File == file).ToArray();
                if (sameFile.Length == 1) return sameFile[0].Item;
                return candidates.Length == 1 ? candidates[0].Item : null;
            }

            public BaseMethodDeclarationSyntax? FindMethod(InvocationExpressionSyntax invocation, BaseMethodDeclarationSyntax from)
            {
                string? owner = null;
                string name;
                switch (invocation.Expression)
                {
                    case IdentifierNameSyntax id: name = id.Identifier.Text; break;
                    case GenericNameSyntax g: name = g.Identifier.Text; break;
                    case MemberAccessExpressionSyntax { Expression: IdentifierNameSyntax typeName } m:
                        owner = typeName.Identifier.Text;
                        name = m.Name.Identifier.Text;
                        break;
                    default: return null;
                }
                int arity = invocation.ArgumentList.Arguments.Count;
                IEnumerable<MethodDeclarationSyntax> named = methods.Select(m => m.Method)
                    .Where(m => m.Identifier.Text == name && m.ParameterList.Parameters.Count(p => p.Default == null) <= arity && arity <= m.ParameterList.Parameters.Count);
                TypeDeclarationSyntax? enclosing = from.Parent as TypeDeclarationSyntax;
                MethodDeclarationSyntax[] matches = owner == null
                    ? named.Where(m => m.Parent == enclosing).ToArray()
                    : named.Where(m => m.Parent is TypeDeclarationSyntax t && t.Identifier.Text == owner).ToArray();
                return matches.Length == 1 ? matches[0] : null;
            }
        }

        static (string JsonType, bool Nullable, string? ItemJsonType, RecordDecl? Record) ClassifyType(string typeText, SyntaxNode scope, TypeIndex types)
        {
            bool nullable = typeText.EndsWith("?", StringComparison.Ordinal);
            string text = nullable ? typeText[..^1] : typeText;
            string? element = ElementType(text);
            if (element != null)
            {
                string itemText = element.EndsWith("?", StringComparison.Ordinal) ? element[..^1] : element;
                RecordDecl? itemRecord = types.FindRecord(itemText, scope);
                return ("array", nullable, itemRecord != null ? "object" : PrimitiveJsonType(itemText), itemRecord);
            }
            RecordDecl? record = types.FindRecord(text, scope);
            return (record != null ? "object" : PrimitiveJsonType(text), nullable, null, record);
        }

        static string? ElementType(string text)
        {
            if (text.EndsWith("[]", StringComparison.Ordinal)) return text[..^2];
            foreach (string generic in new[] { "List<", "IList<", "IReadOnlyList<", "IEnumerable<", "ICollection<", "IReadOnlyCollection<", "HashSet<" })
                if (text.StartsWith(generic, StringComparison.Ordinal) && text.EndsWith(">", StringComparison.Ordinal))
                    return text.Substring(generic.Length, text.Length - generic.Length - 1);
            return null;
        }

        static string PrimitiveJsonType(string text) => text switch
        {
            "string" or "String" or "Guid" or "System.Guid" or "char" or "DateTime" or "DateTimeOffset" or "TimeSpan" => "string",
            "bool" or "Boolean" => "boolean",
            "int" or "long" or "short" or "byte" or "uint" or "ulong" or "ushort" or "sbyte" or "Int32" or "Int64" => "integer",
            "float" or "double" or "decimal" or "Single" or "Double" or "Decimal" => "number",
            "object" or "JsonElement" or "JsonNode" or "JsonObject" => "any",
            _ => "object",
        };

        static string BareTypeName(string typeText)
        {
            string text = typeText.TrimEnd('?');
            int generic = text.IndexOf('<');
            if (generic >= 0) text = text[..generic];
            return text.Split('.')[^1];
        }

        static string TypeText(TypeSyntax? type) => type == null ? "" : Normalize(type.ToString());

        // ---------------------------------------------------------------- attributes

        static AttributeSyntax? FindAttribute(SyntaxList<AttributeListSyntax> lists, string name) =>
            lists.SelectMany(l => l.Attributes).FirstOrDefault(a =>
            {
                string n = a.Name.ToString().Split('.')[^1];
                return n == name || n == name + "Attribute";
            });

        static string? DescriptionOf(SyntaxList<AttributeListSyntax> lists)
        {
            AttributeSyntax? description = FindAttribute(lists, "Description");
            ExpressionSyntax? value = description?.ArgumentList?.Arguments.FirstOrDefault()?.Expression;
            return value == null ? null : ConstantString(value) ?? Normalize(value.ToString());
        }

        static ExpressionSyntax? Argument(AttributeArgumentSyntax[] args, int position, string name)
        {
            AttributeArgumentSyntax? named = args.FirstOrDefault(a =>
                a.NameColon?.Name.Identifier.Text == name || a.NameEquals?.Name.Identifier.Text == Pascal(name));
            if (named != null) return named.Expression;
            AttributeArgumentSyntax[] positional = args.Where(a => a.NameColon == null && a.NameEquals == null).ToArray();
            return position < positional.Length ? positional[position].Expression : null;
        }

        static string Pascal(string name) => name.Length == 0 ? name : char.ToUpperInvariant(name[0]) + name[1..];

        static string? StringValue(ExpressionSyntax? e) => e == null ? null : ConstantString(e);

        static bool BoolValue(ExpressionSyntax? e) => e is LiteralExpressionSyntax l && l.IsKind(SyntaxKind.TrueLiteralExpression);

        /// <summary>A string literal, or a <c>+</c> concatenation of string literals.</summary>
        static string? ConstantString(ExpressionSyntax e) => e switch
        {
            LiteralExpressionSyntax l when l.IsKind(SyntaxKind.StringLiteralExpression) => l.Token.ValueText,
            BinaryExpressionSyntax b when b.IsKind(SyntaxKind.AddExpression)
                => ConstantString(b.Left) is { } left && ConstantString(b.Right) is { } right ? left + right : null,
            ParenthesizedExpressionSyntax p => ConstantString(p.Expression),
            _ => null,
        };

        /// <summary>Whitespace runs collapse to one space, so formatting-only upstream edits cannot move the baseline.</summary>
        static string Normalize(string text) => string.Join(" ", text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

        // ---------------------------------------------------------------- writer

        static string Write(UpstreamInfo upstream, IReadOnlyList<ToolEntry> tools)
        {
            var root = new Dictionary<string, object?>
            {
                ["format"] = Format,
                ["upstream"] = new Dictionary<string, object?>
                {
                    ["repository"] = upstream.Repository,
                    ["commit"] = upstream.Commit,
                    ["committed"] = upstream.Committed,
                    ["note"] = upstream.Note,
                    ["toolSources"] = ToolRoot + "**/*.cs",
                    ["typeSources"] = TypeRoot + "**/*.cs",
                },
                ["toolCount"] = tools.Count,
                ["tools"] = tools.Select(ToolJson).ToArray(),
            };
            var options = new JsonSerializerOptions
            {
                WriteIndented = true,
                Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            };
            return JsonSerializer.Serialize(root, options).Replace("\r\n", "\n") + "\n";
        }

        static Dictionary<string, object?> ToolJson(ToolEntry tool) => new()
        {
            ["name"] = tool.Name,
            ["title"] = tool.Title,
            ["readOnly"] = tool.ReadOnly,
            ["destructive"] = tool.Destructive,
            ["description"] = tool.Description,
            ["source"] = tool.Source,
            ["method"] = tool.Method,
            ["returnType"] = tool.ReturnType,
            ["hostParameters"] = tool.HostParameters,
            ["parameters"] = tool.Parameters.Select(ParameterJson).ToArray(),
            ["results"] = tool.Results.Select(ToJson).ToArray(),
        };

        static Dictionary<string, object?> ParameterJson(ParameterEntry p)
        {
            var json = new Dictionary<string, object?>
            {
                ["name"] = p.Name,
                ["type"] = p.Type,
                ["jsonType"] = p.JsonType,
                ["nullable"] = p.Nullable,
                ["required"] = p.Required,
                ["default"] = p.Default,
                ["description"] = p.Description,
            };
            if (p.ItemJsonType != null) json["itemJsonType"] = p.ItemJsonType;
            if (p.Fields != null) json["fields"] = p.Fields.Select(ParameterJson).ToArray();
            return json;
        }

        static Dictionary<string, object?> ToJson(Shape shape)
        {
            var json = new Dictionary<string, object?> { ["kind"] = shape.Kind };
            if (shape.Type != null) json["type"] = shape.Type;
            if (shape.JsonType != null) json["jsonType"] = shape.JsonType;
            if (shape.Expression != null) json["expression"] = shape.Expression;
            if (shape.Recursive) json["recursive"] = true;
            if (shape.Fields != null)
                json["fields"] = shape.Fields.Select(f => new Dictionary<string, object?>
                {
                    ["name"] = f.Name,
                    ["nullable"] = f.Nullable,
                    ["value"] = ToJson(f.Value),
                }).ToArray();
            if (shape.Items != null) json["items"] = ToJson(shape.Items);
            if (shape.Alternatives != null) json["oneOf"] = shape.Alternatives.Select(ToJson).ToArray();
            if (shape.Blocks != null) json["blocks"] = shape.Blocks.Select(ToJson).ToArray();
            return json;
        }
    }
}
