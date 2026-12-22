// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Core.Composer
{
    public enum PortAccess
    {
        Item = 0,
        List = 1,
        Tree = 2,
    }

    /// <summary>组件端口。字段名单一 canonical,不接受别名。</summary>
    public sealed class PortSpec
    {
        public string Name { get; set; } = "";
        public string Type { get; set; } = "";
        public PortAccess Access { get; set; } = PortAccess.Item;
        public string Description { get; set; } = "";
    }

    /// <summary>一条连线。<c>self</c> 表示本 AiMoGH 组件自身。</summary>
    public sealed class WireSpec
    {
        public string SourceInstanceId { get; set; } = "";
        public string SourceOutput { get; set; } = "";
        public string TargetInstanceId { get; set; } = "";
        public string TargetInput { get; set; } = "";
    }

    /// <summary>
    /// composer 的组件规格。**去别名汤**:每个字段只有一个 canonical 名字,
    /// 未知字段与重复键一律拒绝 —— 从前 Python 侧接受 display_label/displayLabel/label/name/title
    /// 五种写法再"取第一个非空",于是拼错的字段名会静默变成默认值。
    /// </summary>
    public sealed class ComponentSpec
    {
        public string DisplayLabel { get; set; } = "";
        public string Summary { get; set; } = "";
        public string[] Using { get; set; } = Array.Empty<string>();
        public PortSpec[] Inputs { get; set; } = Array.Empty<PortSpec>();
        public PortSpec[] Outputs { get; set; } = Array.Empty<PortSpec>();
        public string[] Body { get; set; } = Array.Empty<string>();
        public WireSpec[] Wires { get; set; } = Array.Empty<WireSpec>();

        static readonly JsonSerializerSettings Strict = new()
        {
            MissingMemberHandling = MissingMemberHandling.Error,
            NullValueHandling = NullValueHandling.Include,
            DateParseHandling = DateParseHandling.None,
            Converters = { new Newtonsoft.Json.Converters.StringEnumConverter { AllowIntegerValues = false } },
        };

        public static ComponentSpec Load(string path)
        {
            string json = File.ReadAllText(path);
            ComponentSpec spec;
            try
            {
                spec = JsonConvert.DeserializeObject<ComponentSpec>(json, Strict)
                    ?? throw new InvalidDataException($"Spec file is empty: {path}");
            }
            catch (JsonException ex)
            {
                throw new InvalidDataException($"Invalid component spec '{path}': {ex.Message}", ex);
            }
            spec.Validate();
            return spec;
        }

        /// <summary>
        /// 从随请求带进来的规格构造。走 router 时规格不是文件 —— 客户端与 router 不共享文件系统。
        /// 重复键在这条路径上由帧层递归拒绝(<c>ControlJson</c>),故这里不再重复检查。
        /// </summary>
        public static ComponentSpec FromJson(JObject? json)
        {
            if (json == null)
            {
                throw new InvalidDataException("Composer command carries no component spec.");
            }
            ComponentSpec spec;
            try
            {
                spec = json.ToObject<ComponentSpec>(JsonSerializer.Create(Strict))
                    ?? throw new InvalidDataException("Component spec is empty.");
            }
            catch (JsonException ex)
            {
                throw new InvalidDataException($"Invalid component spec: {ex.Message}", ex);
            }
            spec.Validate();
            return spec;
        }

        void Validate()
        {
            Require(DisplayLabel, nameof(DisplayLabel));
            Require(Summary, nameof(Summary));

            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (PortSpec port in Inputs.Concat(Outputs))
            {
                Require(port.Name, "port.name");
                Require(port.Type, "port.type");
                if (!seen.Add(port.Name.Trim()))
                {
                    throw new InvalidDataException($"Duplicate port name: {port.Name}");
                }
            }
            foreach (WireSpec wire in Wires)
            {
                Require(wire.SourceInstanceId, "wire.sourceInstanceId");
                Require(wire.SourceOutput, "wire.sourceOutput");
                Require(wire.TargetInstanceId, "wire.targetInstanceId");
                Require(wire.TargetInput, "wire.targetInput");
            }
        }

        /// <summary>apply 会把脚本推到真实组件上,空 body 等于把用户的脚本清空,必须拒绝。</summary>
        public void ValidateForApply()
        {
            if (Body.Length == 0 || Body.All(string.IsNullOrWhiteSpace))
            {
                throw new InvalidDataException("component.body must contain at least one statement for apply.");
            }
        }

        static void Require(string value, string field)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                throw new InvalidDataException($"{field} is required.");
            }
        }

        /// <summary>Newtonsoft 默认容忍重复键(后者覆盖前者)。规格文件里出现重复键说明作者意图不明,拒绝。</summary>
        public static void RejectDuplicateKeys(string json)
        {
            using var reader = new JsonTextReader(new StringReader(json));
            var scopes = new Stack<HashSet<string>>();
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
                        if (scopes.Count > 0 && !scopes.Peek().Add(name))
                        {
                            throw new InvalidDataException($"Duplicate spec key: {name}");
                        }
                        break;
                }
            }
        }

        public JObject ToJson() => JObject.FromObject(this, JsonSerializer.Create(Strict));
    }
}
