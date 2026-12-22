// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security.Cryptography;
using System.Text;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core.Composer;
using AiMo.Router.Core.Sequence;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Core.Runs
{
    /// <summary>
    /// 请求身份摘要 —— 回答「同一个 RunId 再来一次,是重试,还是换了内容却复用了标识」。
    ///
    /// 编码方式与编译缓存键同源:对**长度前缀二进制元组**取 SHA-256,不做字符串拼接
    /// (拼接下 <c>("ab","c")</c> 与 <c>("a","bc")</c> 会撞)。
    ///
    /// **刻意排除 <c>DeadlineUtc</c>**:它是调用方的耐心,不是要做的事。
    /// 断线重连后重投同一次请求必然带一个新的截止时间,把它算进摘要等于让幂等永远失效 ——
    /// 而幂等的全部用处正是断线重连。同理排除 <c>ResponsePath</c>(第一跳没有它)。
    /// </summary>
    public static class RouterRequestDigest
    {
        const string ExecuteSalt = "aimo-router-execute-v1";
        const string ComposeSalt = "aimo-router-compose-v1";
        const string SequenceSalt = "aimo-router-sequence-v1";

        public static string Of(SkillRunRequest request)
        {
            ArgumentNullException.ThrowIfNull(request);

            using var buffer = new MemoryStream();
            using (var writer = new BinaryWriter(buffer, Encoding.UTF8, leaveOpen: true))
            {
                Text(writer, ExecuteSalt);
                Text(writer, request.SchemaVersion);
                writer.Write(request.RunId.ToByteArray());
                // 实例身份进摘要:同一个 RunId 换一个目标进程重发,必须被幂等挡下 ——
                // 否则"重试"会安静地落到另一个 Rhino 上,而调用方以为那是同一次运行。
                writer.Write(request.HostInstanceId.ToByteArray());
                Text(writer, request.AgentId);
                Text(writer, request.ConversationId);
                writer.Write((int)request.Kind);
                writer.Write((int)request.Scope);
                Text(writer, request.FullCode);
                Text(writer, request.OperationName);
                Text(writer, request.OperationVersion);
                Text(writer, Canonical(request.Parameters));
                Target(writer, request.Target);
                Text(writer, request.TargetRef);
                writer.Write(request.ExpectedGeneration);
                // 重试身份进摘要:否则"带答案的重试"与"不带答案的原请求"摘要相同,
                // 幂等会把前者当成后者的重投并把旧报告再给一遍 —— 答案根本不会被执行。
                writer.Write(request.ContinuationOfRunId.ToByteArray());
                Responses(writer, request.InputResponses);
                Text(writer, request.UndoPolicy);
                writer.Write((int)request.GroundingMode);
                Text(writer, request.Author);
                Text(writer, request.Description);
                Text(writer, request.Question);
                writer.Write(request.LangInCN);
                // Appended only for packages, so every single-file request keeps its existing digest.
                if (request.SupportFiles != null)
                {
                    Text(writer, "support-files-v1");
                    writer.Write(request.SupportFiles.Length);
                    foreach (CodePackageSourceFile file in request.SupportFiles)
                    {
                        Text(writer, file.Path);
                        Text(writer, file.Content);
                    }
                }
                // Appended only when supplied, so every request without it keeps its existing digest.
                KeepInputs(writer, request.KeepInputs);
            }
            return Hex(buffer.ToArray());
        }

        static void KeepInputs(BinaryWriter writer, bool? keepInputs)
        {
            if (keepInputs == null) return;
            Text(writer, "keep-inputs-v1");
            writer.Write(keepInputs.Value);
        }

        public static string Of(ComposerCommand command)
        {
            ArgumentNullException.ThrowIfNull(command);

            using var buffer = new MemoryStream();
            using (var writer = new BinaryWriter(buffer, Encoding.UTF8, leaveOpen: true))
            {
                Text(writer, ComposeSalt);
                writer.Write(command.RunId.ToByteArray());
                writer.Write(command.HostInstanceId.ToByteArray());
                writer.Write((int)command.Action);
                Text(writer, Canonical(command.Spec));
                Text(writer, command.OutputPath);
                Target(writer, command.Target);
                writer.Write(command.LangInCN);
            }
            return Hex(buffer.ToArray());
        }

        /// <summary>
        /// 序列的摘要。**逐步入摘要** —— 只按步数或首步取摘要，两次「同 RunId、只改了第三步」的
        /// 请求就会被判为重投并把旧结果原样还回去，而调用方以为改动生效了。
        /// </summary>
        public static string Of(SequenceCommand command)
        {
            ArgumentNullException.ThrowIfNull(command);

            using var buffer = new MemoryStream();
            using (var writer = new BinaryWriter(buffer, Encoding.UTF8, leaveOpen: true))
            {
                Text(writer, SequenceSalt);
                writer.Write(command.RunId.ToByteArray());
                writer.Write(command.HostInstanceId.ToByteArray());
                Text(writer, command.AgentId);
                Text(writer, command.ConversationId);
                writer.Write((int)command.OnFailure);
                Target(writer, command.Target);
                writer.Write(command.Steps.Length);
                foreach (SequenceStep step in command.Steps)
                {
                    writer.Write((int)step.Kind);
                    Text(writer, step.OperationName);
                    Text(writer, step.OperationVersion);
                    Text(writer, Canonical(step.Parameters));
                    Text(writer, step.FullCode);
                    writer.Write(step.ExpectedGeneration);
                }
                writer.Write(command.LangInCN);
                // Per-step KeepInputs, appended only when some step supplies it: sequences without it keep their
                // existing digest. One byte per step (0 omitted, 1 false, 2 true) keeps positions unambiguous.
                if (command.Steps.Any(step => step.KeepInputs != null))
                {
                    Text(writer, "step-keep-inputs-v1");
                    foreach (SequenceStep step in command.Steps)
                    {
                        writer.Write((byte)(step.KeepInputs == null ? 0 : step.KeepInputs.Value ? 2 : 1));
                    }
                }
            }
            return Hex(buffer.ToArray());
        }

        /// <summary>
        /// 规范化 JSON:递归按属性名排序后再序列化。
        ///
        /// JSON 对象的属性**顺序无语义**,而 <c>JObject.ToString</c> 保留的是解析时的插入序。
        /// 不归一就意味着:同一份参数换个书写顺序重投,摘要就不同,幂等把一次合法重试判成"RunId 被复用"
        /// 并拒绝掉 —— 而幂等的全部用处正是让重试安全。
        /// </summary>
        static string Canonical(JToken? token) =>
            token == null ? "" : Sort(token).ToString(Newtonsoft.Json.Formatting.None);

        static JToken Sort(JToken token)
        {
            switch (token)
            {
                case JObject source:
                    var sorted = new JObject();
                    foreach (JProperty property in source.Properties()
                                 .OrderBy(property => property.Name, StringComparer.Ordinal))
                    {
                        sorted.Add(property.Name, Sort(property.Value));
                    }
                    return sorted;

                case JArray array:
                    // 数组的**顺序有语义**,不排 —— 排了就把 [1,2] 与 [2,1] 判成同一件事。
                    return new JArray(array.Select(Sort));

                default:
                    return token;
            }
        }

        /// <summary>
        /// 作答进摘要。**按键排序**后再编码 —— 字典的书写顺序无语义,
        /// 不归一就意味着同一份答案换个顺序重投会被判成"RunId 被复用"并拒掉,
        /// 而幂等的全部用处正是让重试安全(与 <see cref="Canonical"/> 对 JSON 对象是同一条理由)。
        /// </summary>
        static void Responses(BinaryWriter writer, InputResponses? responses)
        {
            if (responses == null)
            {
                writer.Write(false);
                return;
            }
            writer.Write(true);
            writer.Write(responses.InputRequestId.ToByteArray());

            Dictionary<string, string> answers = responses.Answers ?? new Dictionary<string, string>();
            writer.Write(answers.Count);
            // 键先**规范化再排序**。字典按 OrdinalIgnoreCase 判等，于是 `Layer` 与 `layer` 是同一个键，
            // 但字典里存下来的是先写进去的那个拼法 —— 直接编码原串会让两份语义相同的答案得到不同摘要，
            // 而那正是幂等要认成同一次重试的东西。
            foreach (KeyValuePair<string, string> answer in answers
                         .Select(a => new KeyValuePair<string, string>(
                             (a.Key ?? "").ToLowerInvariant(), a.Value))
                         .OrderBy(a => a.Key, StringComparer.Ordinal))
            {
                Text(writer, answer.Key);
                Text(writer, answer.Value);
            }
        }

        static void Target(BinaryWriter writer, SkillRunTargetSelector? target)
        {
            if (target == null)
            {
                writer.Write(false);
                return;
            }
            writer.Write(true);
            writer.Write((int)target.Kind);
            writer.Write(target.RhinoDocumentId.ToByteArray());
            writer.Write(target.DocumentId.ToByteArray());
            writer.Write(target.InstanceId.ToByteArray());
            Text(writer, target.DocumentName);
            Text(writer, target.ComponentName);
        }

        static void Text(BinaryWriter writer, string? value)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(value ?? "");
            writer.Write(bytes.Length);
            writer.Write(bytes);
        }

        static string Hex(byte[] payload)
        {
            byte[] hash = SHA256.HashData(payload);
            return Convert.ToHexString(hash).ToLowerInvariant();
        }
    }
}
