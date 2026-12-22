// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using AiMo.Common.Canvas;
using Xunit;

namespace AiMo.Common.Tests
{
    public class CanvasContractGuardTests
    {
        [Fact]
        public void CanvasDtoPropertyGraphIsNotRecursive()
        {
            Type[] canvasTypes = typeof(WireGraphResult).Assembly.GetTypes()
                .Where(type => string.Equals(type.Namespace, "AiMo.Common.Canvas", StringComparison.Ordinal))
                .ToArray();

            foreach (Type root in canvasTypes)
            {
                Assert.False(
                    Reaches(root, root, new HashSet<Type>()),
                    $"{root.FullName} recursively references itself; OperationSchema would degrade that branch to an untyped object.");
            }
        }

        [Fact]
        public void WireBuilderPublicShapeContainsNoRecipientDirection()
        {
            MethodInfo build = Assert.Single(typeof(WireBuilder).GetMethods(BindingFlags.Public | BindingFlags.Static));
            ParameterInfo parameter = Assert.Single(build.GetParameters());

            Assert.Equal(typeof(InputPortSources[]), parameter.ParameterType);
            Assert.DoesNotContain(
                typeof(InputPortSources).GetProperties(BindingFlags.Public | BindingFlags.Instance),
                property => property.Name.Contains("Recipient", StringComparison.OrdinalIgnoreCase));
        }

        [Fact]
        public void UnavailableFieldConstantsAreExactlyTheClosedVocabulary()
        {
            string[] actual = typeof(UnavailableFieldPath)
                .GetFields(BindingFlags.Public | BindingFlags.Static)
                .Where(field => field.IsLiteral && field.FieldType == typeof(string))
                .Select(field => (string)field.GetRawConstantValue()!)
                .OrderBy(value => value, StringComparer.Ordinal)
                .ToArray();

            // 两条 typeName 是 2026-08-07 实测后补进来的，理由留在这里免得日后被当成随手加的:
            // 归档里 param_input / param_output 的 item 全集是
            // Access, Description, Hidden, InstanceGuid, InternalExpression, Mapping, Name, NickName, Optional, Source, SourceCount
            // —— 没有类型名。它是活对象的运行时属性,归档不持久化,离线来源只能标为不可得。
            // 词汇表是**闭集**:再加之前先回 design F3 写清依据,别直接改这里让测试变绿。
            Assert.Equal(
                new[]
                {
                    "libraries",
                    "purpose.text",
                    "units[].libraryIds",
                    "wireGraph.objects[].category",
                    "wireGraph.objects[].inputs[].typeName",
                    "wireGraph.objects[].outputs[].typeName",
                    "wireGraph.objects[].subCategory",
                },
                actual);
        }

        [Fact]
        public void CanvasPublicSignaturesCarryNoHostSdkTypes()
        {
            Type[] canvasTypes = typeof(WireGraphResult).Assembly.GetTypes()
                .Where(type => string.Equals(type.Namespace, "AiMo.Common.Canvas", StringComparison.Ordinal))
                .ToArray();

            IEnumerable<Type> signatures = canvasTypes
                .SelectMany(type => type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                    .Select(property => property.PropertyType)
                    .Concat(type.GetMethods(BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly)
                        .SelectMany(method => method.GetParameters().Select(parameter => parameter.ParameterType)
                            .Append(method.ReturnType))));

            Assert.DoesNotContain(signatures.SelectMany(Flatten), type =>
            {
                string assembly = type.Assembly.GetName().Name ?? "";
                return assembly.Contains("Grasshopper", StringComparison.OrdinalIgnoreCase)
                    || assembly.Contains("Rhino", StringComparison.OrdinalIgnoreCase);
            });
        }

        static bool Reaches(Type current, Type target, HashSet<Type> path)
        {
            current = ElementType(current);
            if (!string.Equals(current.Namespace, "AiMo.Common.Canvas", StringComparison.Ordinal)) return false;
            if (!path.Add(current)) return current == target;

            foreach (PropertyInfo property in current.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                Type next = ElementType(property.PropertyType);
                if (next == target || Reaches(next, target, path)) return true;
            }

            path.Remove(current);
            return false;
        }

        static Type ElementType(Type type)
        {
            if (type.IsArray) return ElementType(type.GetElementType()!);
            if (type.IsGenericType)
            {
                Type[] arguments = type.GetGenericArguments();
                if (arguments.Length == 1) return ElementType(arguments[0]);
            }
            return type;
        }

        static IEnumerable<Type> Flatten(Type type)
        {
            yield return type;
            if (type.IsArray)
            {
                foreach (Type nested in Flatten(type.GetElementType()!)) yield return nested;
            }
            else if (type.IsGenericType)
            {
                foreach (Type argument in type.GetGenericArguments())
                {
                    foreach (Type nested in Flatten(argument)) yield return nested;
                }
            }
        }
    }
}
