// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Grasshopper;
using AiMo.Compile.Localization;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;
using System.Collections.Generic;

namespace AiMo.Compile.GHAiMo
{
    public static class GH_SyntaxAnalyzer
    {
        static readonly string[] methodNames = new string[] { "GetTree", "GetList", "GetItem", "SetTree", "SetList", "SetItem" };

        public static GhParameterDescriptor[] FindMethodCalls(
            SyntaxNode root, bool langInCN, out string printInfo, out bool canSendToGH)
        {
            Dictionary<string, GhParameterDescriptor> methodCalls = new Dictionary<string, GhParameterDescriptor>();
            printInfo = "";
            canSendToGH = true;
            SemanticModel semanticModel = CreateSemanticModel(root);

            var invocationExpressions = root.DescendantNodes().OfType<InvocationExpressionSyntax>();
            int index = 0;
            foreach (var invocation in invocationExpressions)
            {
                string methodName = "";
                string paramName = "";
                string typeName = "";
                if (invocation.Expression is GenericNameSyntax genericName)
                {
                    methodName = genericName.Identifier.Text;
                    typeName = genericName.TypeArgumentList.Arguments.FirstOrDefault()?.ToString() ?? "";
                }
                else if (invocation.Expression is MemberAccessExpressionSyntax memberAccess)
                {
                    if (memberAccess.Name is GenericNameSyntax memberGenericName)
                    {
                        methodName = memberGenericName.Identifier.Text;
                        typeName = memberGenericName.TypeArgumentList.Arguments.FirstOrDefault()?.ToString() ?? "";
                    }
                    else if (memberAccess.Name is IdentifierNameSyntax memberIdentifierName)
                    {
                        methodName = memberIdentifierName.Identifier.Text;
                    }
                }
                else if (invocation.Expression is IdentifierNameSyntax identifierNameSyntax)
                {
                    methodName = identifierNameSyntax.Identifier.Text;
                }

                if (!methodNames.Contains(methodName))
                {
                    continue;
                }

                var paramNameArgument = invocation.ArgumentList.Arguments[0];
                if (TryResolveConstString(paramNameArgument.Expression, semanticModel, out string resolvedParamName))
                {
                    paramName = resolvedParamName;
                }
                else
                {
                    LinePosition linePosStart = invocation.GetLocation().GetLineSpan().Span.Start;
                    printInfo += $"\n{Local.Get("Must use const string as paramName:", langInCN)}\n    {invocation}  [Ln: {linePosStart.Line + 1}]";
                    canSendToGH = false;
                    continue;
                }

                if (string.IsNullOrEmpty(typeName))
                {
                    ExpressionSyntax? secondArgument = invocation.ArgumentList.Arguments.ElementAtOrDefault(1)?.Expression;
                    if (TryInferTypeName(methodName, secondArgument, semanticModel, out string inferredTypeName))
                    {
                        typeName = inferredTypeName;
                    }
                    else if (secondArgument is DeclarationExpressionSyntax outExpression)
                    {
                        if (outExpression.Type is GenericNameSyntax outGenericType)
                        {
                            typeName = outGenericType.TypeArgumentList.Arguments.FirstOrDefault()?.ToString() ?? "";
                        }
                        else if (outExpression.Type is ArrayTypeSyntax outArrayType)
                        {
                            typeName = outArrayType.ElementType.ToString();
                        }
                        else
                        {
                            typeName = outExpression.Type.ToString();
                        }
                    }
                    else if (secondArgument != null)
                    {
                        if (secondArgument is LiteralExpressionSyntax literalExpressionSyntax)
                        {
                            switch (literalExpressionSyntax.Kind())
                            {
                                case SyntaxKind.NumericLiteralExpression:
                                    typeName = "double";
                                    break;
                                default:
                                    typeName = literalExpressionSyntax.Kind().ToString();
                                    break;
                            }
                        }
                        else
                        {
                            typeName = secondArgument.ToString();
                            LinePosition linePosStart = invocation.GetLocation().GetLineSpan().Span.Start;
                            string tempInfo = string.Format(Local.Get("The param type in not clear, you can use {0}<T> to assign a specific type.", langInCN), methodName);
                            printInfo += $"\n{tempInfo}\n    {invocation}  [Ln: {linePosStart.Line + 1}]";
                        }
                    }
                }

                GhParameterDescriptor info = new GhParameterDescriptor(index++, methodName, paramName, typeName);
                string key = GetParamKey(info);
                if (methodCalls.TryGetValue(key, out GhParameterDescriptor existingInfo))
                {
                    if (!IsSameParamSignature(existingInfo, info))
                    {
                        LinePosition linePosStart = invocation.GetLocation().GetLineSpan().Span.Start;
                        printInfo += $"\n{Local.Get("Cannot set same paramName with different data type", langInCN)}\n    {invocation}  [Ln: {linePosStart.Line + 1}]";
                        canSendToGH = false;
                    }
                }
                else
                {
                    methodCalls.Add(key, info);
                }
            }

            GhParameterDescriptor[] resultInfos = methodCalls.Values.OrderBy(x => x.Index).ToArray();
            if (resultInfos.Length == 0)
            {
                printInfo += "\n" + Local.Get("Warning: you have not set any Input or Output Param of this Grasshopper Component.", langInCN);
            }

            return resultInfos;
        }

        static bool TryInferTypeName(string methodName, ExpressionSyntax? expression, SemanticModel semanticModel, out string typeName)
        {
            if (expression == null)
            {
                typeName = "";
                return false;
            }

            if (expression is DeclarationExpressionSyntax declarationExpression)
            {
                if (TryInferTypeNameFromDeclaredTypeSyntax(methodName, declarationExpression.Type, out typeName))
                {
                    return true;
                }
            }

            ITypeSymbol? semanticType = semanticModel.GetTypeInfo(expression).Type;
            if (semanticType != null)
            {
                typeName = NormalizeTypeName(methodName, semanticType);
                if (!string.IsNullOrWhiteSpace(typeName))
                {
                    return true;
                }
            }

            ISymbol? symbol = semanticModel.GetSymbolInfo(expression).Symbol;
            if (symbol is ILocalSymbol localSymbol && localSymbol.Type != null)
            {
                typeName = NormalizeTypeName(methodName, localSymbol.Type);
                if (!string.IsNullOrWhiteSpace(typeName))
                {
                    return true;
                }
            }
            if (symbol is IParameterSymbol parameterSymbol && parameterSymbol.Type != null)
            {
                typeName = NormalizeTypeName(methodName, parameterSymbol.Type);
                if (!string.IsNullOrWhiteSpace(typeName))
                {
                    return true;
                }
            }
            if (symbol is IFieldSymbol fieldSymbol && fieldSymbol.Type != null)
            {
                typeName = NormalizeTypeName(methodName, fieldSymbol.Type);
                if (!string.IsNullOrWhiteSpace(typeName))
                {
                    return true;
                }
            }
            if (symbol is IPropertySymbol propertySymbol && propertySymbol.Type != null)
            {
                typeName = NormalizeTypeName(methodName, propertySymbol.Type);
                if (!string.IsNullOrWhiteSpace(typeName))
                {
                    return true;
                }
            }

            typeName = "";
            return false;
        }

        static bool TryInferTypeNameFromDeclaredTypeSyntax(string methodName, TypeSyntax typeSyntax, out string typeName)
        {
            if (typeSyntax is ArrayTypeSyntax arrayType)
            {
                typeName = methodName.EndsWith("List") ?
                    arrayType.ElementType.ToString() :
                    arrayType.ToString();
                return true;
            }

            if (typeSyntax is GenericNameSyntax genericType)
            {
                string genericTypeName = genericType.Identifier.Text;
                SeparatedSyntaxList<TypeSyntax> arguments = genericType.TypeArgumentList.Arguments;
                if ((methodName.EndsWith("List") || methodName.EndsWith("Tree")) && arguments.Count > 0)
                {
                    typeName = arguments[0].ToString();
                    return true;
                }
                typeName = genericTypeName;
                return true;
            }

            typeName = typeSyntax.ToString();
            return !string.IsNullOrWhiteSpace(typeName);
        }

        static string NormalizeTypeName(string methodName, ITypeSymbol typeSymbol)
        {
            if (methodName.EndsWith("List"))
            {
                ITypeSymbol? itemType = TryGetCollectionItemType(typeSymbol);
                if (itemType != null)
                {
                    return itemType.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat);
                }
            }
            else if (methodName.EndsWith("Tree"))
            {
                ITypeSymbol? itemType = TryGetFirstTypeArgument(typeSymbol);
                if (itemType != null)
                {
                    return itemType.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat);
                }
            }

            return typeSymbol.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat);
        }

        static ITypeSymbol? TryGetCollectionItemType(ITypeSymbol typeSymbol)
        {
            if (typeSymbol is IArrayTypeSymbol arrayType)
            {
                return arrayType.ElementType;
            }
            if (typeSymbol is INamedTypeSymbol namedType && namedType.TypeArguments.Length > 0)
            {
                return namedType.TypeArguments[0];
            }
            return null;
        }

        static ITypeSymbol? TryGetFirstTypeArgument(ITypeSymbol typeSymbol)
        {
            if (typeSymbol is INamedTypeSymbol namedType && namedType.TypeArguments.Length > 0)
            {
                return namedType.TypeArguments[0];
            }
            return null;
        }

        static string GetParamKey(GhParameterDescriptor info)
        {
            string side = info.MethodName.StartsWith("Get", StringComparison.Ordinal) ? "Get" : "Set";
            return side + "|" + info.ParamName;
        }

        static bool IsSameParamSignature(GhParameterDescriptor left, GhParameterDescriptor right)
        {
            return string.Equals(left.MethodName, right.MethodName, StringComparison.Ordinal)
                && string.Equals(left.TypeName, right.TypeName, StringComparison.Ordinal);
        }

        static SemanticModel CreateSemanticModel(SyntaxNode root)
        {
            SyntaxTree tree = root.SyntaxTree;
            CSharpCompilation compilation = CSharpCompilation.Create(
                assemblyName: "AiMo.Compile.GH_SyntaxAnalyzer",
                syntaxTrees: new[] { tree },
                references: new[]
                {
                    MetadataReference.CreateFromFile(typeof(object).Assembly.Location),
                });
            return compilation.GetSemanticModel(tree, ignoreAccessibility: true);
        }

        static bool TryResolveConstString(ExpressionSyntax expression, SemanticModel semanticModel, out string value)
        {
            Optional<object?> constantValue = semanticModel.GetConstantValue(expression);
            if (constantValue.HasValue && constantValue.Value is string stringValue)
            {
                value = stringValue;
                return true;
            }

            value = "";
            return false;
        }
    }
}
