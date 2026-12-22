// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Converters;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 全体 v2 控制契约的唯一 JSON 配置来源(Newtonsoft.Json,与 Rhino/GH 宿主同库,
    /// 避免 net48 插件引入额外传递依赖)。约定:枚举以字符串编码且拒绝整数越界值;拒绝未映射(旧/未知)字段;
    /// 显式写出 null(往返保真)。任何序列化控制 DTO 的代码都 SHALL 复用此配置。
    /// </summary>
    public static class ControlJson
    {
        /// <summary>
        /// **每次返回新实例**。先前这三个是共享单例:`JsonSerializerSettings` 的属性与 `Converters`
        /// 集合都是公开可变的,而 `JsonSerializer` 本身也不是可安全共享的通用并发单例 ——
        /// 一进程一调用时这些都构不成问题,常驻进程里任何一处误改都会污染此后所有序列化。
        /// 构造代价只是几个字段赋值,不值得为它冒这个险。
        /// </summary>
        public static JsonSerializerSettings Settings => Create(Formatting.None);

        public static JsonSerializerSettings IndentedSettings => Create(Formatting.Indented);

        /// <summary>与 <see cref="Settings"/> 同配置的 serializer,用于 JToken.FromObject 等按对象转换的场景。</summary>
        public static JsonSerializer Serializer => JsonSerializer.Create(Create(Formatting.None));

        static JsonSerializerSettings Create(Formatting formatting)
        {
            var settings = new JsonSerializerSettings
            {
                Formatting = formatting,
                // v2 不双读:拒绝未映射(旧/未知)字段,而非静默丢弃。
                MissingMemberHandling = MissingMemberHandling.Error,
                NullValueHandling = NullValueHandling.Include,
                DateParseHandling = DateParseHandling.None,
                DateFormatHandling = DateFormatHandling.IsoDateFormat,
            };
            // 枚举只接受字符串名,拒绝整数值(封闭枚举集,挡掉 Kind=99 之类越界值)。
            settings.Converters.Add(new StringEnumConverter { AllowIntegerValues = false });
            return settings;
        }

        public static string Serialize<T>(T value)
        {
            return JsonConvert.SerializeObject(value, Settings);
        }

        /// <summary>
        /// 反序列化。**任意深度**的重复键一律拒绝 —— Newtonsoft 默认让后者覆盖前者,于是
        /// <c>{"radius":1,"radius":2}</c> 会静默取 2,而调用方以为自己表达的是 1。
        /// operation 的 Parameters 是自由 JSON,这条必须递归生效,不能只保护外层 DTO。
        /// </summary>
        public static T? Deserialize<T>(string json)
        {
            if (HasDuplicateProperties(json))
            {
                throw new JsonSerializationException("Duplicate property name in JSON payload.");
            }
            return JsonConvert.DeserializeObject<T>(json, Settings);
        }

        /// <summary>任意深度的重复属性名(大小写不敏感,与绑定行为一致)或注释即视为畸形。</summary>
        public static bool HasDuplicateProperties(string raw)
        {
            if (string.IsNullOrEmpty(raw))
            {
                return false;
            }
            using var stringReader = new StringReader(raw);
            using var reader = new JsonTextReader(stringReader) { DateParseHandling = DateParseHandling.None };
            var scopes = new Stack<HashSet<string>>();
            try
            {
                while (reader.Read())
                {
                    switch (reader.TokenType)
                    {
                        case JsonToken.StartObject:
                            scopes.Push(new HashSet<string>(StringComparer.OrdinalIgnoreCase));
                            break;
                        case JsonToken.EndObject:
                            if (scopes.Count > 0) scopes.Pop();
                            break;
                        case JsonToken.PropertyName:
                            string name = reader.Value as string ?? "";
                            if (scopes.Count > 0 && !scopes.Peek().Add(name)) return true;
                            break;
                        case JsonToken.Comment:
                            // Newtonsoft 默认容忍注释;控制面收紧为畸形。
                            return true;
                    }
                }
            }
            catch (JsonException)
            {
                // 畸形交由 Deserialize 统一拒绝。
                return false;
            }
            return false;
        }
    }
}
