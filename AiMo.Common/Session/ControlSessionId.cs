// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using Newtonsoft.Json;

namespace AiMo.Common.Session
{
    /// <summary>控制会话标识(不透明 id)。与 AI transcript 无关;JSON 中编码为普通字符串。</summary>
    [JsonConverter(typeof(ControlSessionIdConverter))]
    public readonly struct ControlSessionId : IEquatable<ControlSessionId>
    {
        public ControlSessionId(string value)
        {
            Value = value;
        }

        public string Value { get; }

        public bool IsEmpty => string.IsNullOrEmpty(Value);

        public static ControlSessionId New()
        {
            return new ControlSessionId(Guid.NewGuid().ToString("N"));
        }

        public bool Equals(ControlSessionId other)
        {
            return string.Equals(Value, other.Value, StringComparison.Ordinal);
        }

        public override bool Equals(object obj)
        {
            return obj is ControlSessionId other && Equals(other);
        }

        public override int GetHashCode()
        {
            return Value == null ? 0 : Value.GetHashCode();
        }

        public override string ToString()
        {
            return Value ?? "";
        }
    }

    internal sealed class ControlSessionIdConverter : JsonConverter<ControlSessionId>
    {
        public override void WriteJson(JsonWriter writer, ControlSessionId value, JsonSerializer serializer)
        {
            writer.WriteValue(value.Value);
        }

        public override ControlSessionId ReadJson(JsonReader reader, Type objectType, ControlSessionId existingValue, bool hasExistingValue, JsonSerializer serializer)
        {
            if (reader.TokenType == JsonToken.Null)
            {
                return default;
            }
            return new ControlSessionId(reader.Value?.ToString());
        }
    }
}
