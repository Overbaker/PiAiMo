// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Session;

namespace AiMo.Common.Targeting
{
    /// <summary>
    /// handle 与它周围两份身份来源的一致性规则。
    ///
    /// <see cref="TargetHandle.TryParse"/> 只保证**形状**合法,看不出串里的身份与同一次请求携带的
    /// 显式选择器、或宿主回报的活体元数据是不是同一个目标。少了这一层,两种自相矛盾的输入都会安静通过:
    /// 调用方带着 A 的 handle 和 B 的选择器 —— 谁赢取决于代码路径;宿主在 Rhino 会话里回一份带 GH 组件
    /// 的元数据 —— 组件段被静默丢掉,拼出一个**规范但指错**的 handle。
    ///
    /// **不定义优先级规则**:两个来源不一致时一律判死,而不是挑一个。挑一个就意味着另一个被无声忽略,
    /// 而调用方无从知道自己指的目标已经被换掉了。
    /// </summary>
    public static class TargetHandlePolicy
    {
        /// <summary>
        /// handle 与同一次请求里的显式选择器逐段比对。
        ///
        /// 空 Guid 是「未指定」而不是「指定为空」,不参与比对 —— 本条约束的是**同时出现**的那些段。
        /// 反过来,Rhino handle 的组件段恒为 <see cref="TargetHandle.Absent"/>,
        /// 因此选择器给出组件必然判死:那是在指一个 Rhino handle 描述不了的目标。
        /// </summary>
        public static bool AgreesWith(
            TargetHandle handle, SkillRunTargetSelector selector, Guid hostInstanceId, out string mismatch)
        {
            if (handle.Kind != selector.Kind)
            {
                mismatch = $"Handle targets {handle.Kind} but the selector targets {selector.Kind}.";
                return false;
            }
            if (!SegmentAgrees(handle.Host, hostInstanceId, "host instance", out mismatch))
            {
                return false;
            }
            // GH handle 的文档段是**画布文档**;选择器的 RhinoDocumentId 在 handle 里没有对应段,故不比。
            Guid document = handle.Kind == TargetKind.Grasshopper
                ? selector.DocumentId
                : selector.RhinoDocumentId;
            if (!SegmentAgrees(handle.Document, document, "document", out mismatch))
            {
                return false;
            }
            return SegmentAgrees(handle.Component, selector.InstanceId, "component", out mismatch);
        }

        /// <summary>
        /// 宿主回报的身份字段必须属于 <paramref name="kind"/> 那一族。
        ///
        /// Rhino 会话回来的元数据带着 GH 的文档或组件,说明这两份东西根本不是同一个目标。
        /// 而 Rhino handle 里没有组件段,不挡住就只能把它丢掉 —— 于是拼出的 handle 规范却指错,
        /// 一路带到下一跳才失败,离真正的原因已经很远。
        ///
        /// GH 侧同时钉住「有组件却没有文档」:那是 <see cref="TargetHandle.Create"/> 会抛的形状,
        /// 在这里判死才换得到一个稳定错误码,而不是从 stamping 路径里飞出一个 ArgumentException。
        /// </summary>
        public static bool DescribesKind(TargetKind kind, SkillRunTargetInfo target, out string violation)
        {
            if (kind == TargetKind.Rhino)
            {
                if (target.DocumentId != Guid.Empty || target.InstanceId != Guid.Empty)
                {
                    violation = "A Rhino session reported Grasshopper document or component identity.";
                    return false;
                }
            }
            else if (target.InstanceId != Guid.Empty && target.DocumentId == Guid.Empty)
            {
                violation = "A Grasshopper component was reported without the document holding it.";
                return false;
            }

            violation = "";
            return true;
        }

        /// <summary>
        /// resume 回来的活体元数据必须仍然是 handle 描述的那个目标。
        ///
        /// **这道校验只能在 Router 做,而且它是唯一能做的地方**:resume 的控制帧只带
        /// 会话 id 与 agent id,handle 的 <c>d</c>/<c>t</c> 段根本不过线,宿主看不见它们;
        /// 而 Router 手里同时有请求的 handle 与宿主回报的完整身份。
        ///
        /// 它挡的不是"截断碰撞"本身 —— 8hex 换不回调用方原本的 128 位身份,那是信息论的界。
        /// 它挡的是**碰撞的后果**:会话前缀是截断的,若调用方那条绑定已被 LRU 淘汰、
        /// 而另一条同前缀的绑定还活着,宿主会当作命中并恢复到**别人的目标**上去。
        /// 那条绑定指向另一个文档,于是这里的逐段比对把它抓出来。
        ///
        /// 与 <see cref="AgreesWith"/> 不同,这里是**严格**比对:活体身份为空就要求 handle 那一段是
        /// <see cref="TargetHandle.Absent"/>。空在这里不是"未指定",而是宿主明确报告"没有"。
        /// </summary>
        public static bool MatchesLiveTarget(TargetHandle handle, SkillRunTargetInfo target, out string mismatch)
        {
            bool grasshopper = handle.Kind == TargetKind.Grasshopper;
            return SegmentIs(handle.Document, grasshopper ? target.DocumentId : target.RhinoDocumentId,
                       "document", out mismatch)
                && SegmentIs(handle.Component, grasshopper ? target.InstanceId : Guid.Empty,
                       "component", out mismatch);
        }

        /// <summary>
        /// resume 回来的会话身份必须仍以 handle 的 <c>s</c> 段为前缀。
        /// 宿主本来就是按这个前缀查的绑定,所以它当下恒成立 —— 留着是因为它**廉价且是断言**:
        /// 哪天宿主改成"查不到就新建一次会话",这里会立刻红,而不是让调用方拿着一个
        /// 指向别处的 handle 继续用下去。
        /// </summary>
        public static bool MatchesLiveSession(TargetHandle handle, ControlSessionId session, out string mismatch)
        {
            string value = session.Value ?? "";
            if (value.StartsWith(handle.Session, StringComparison.Ordinal))
            {
                mismatch = "";
                return true;
            }

            mismatch = $"Handle session '{handle.Session}' is not a prefix of the resumed session id.";
            return false;
        }

        static bool SegmentIs(string segment, Guid live, string name, out string mismatch)
        {
            string expected = live == Guid.Empty ? TargetHandle.Absent : ShortId.Of(live);
            if (string.Equals(segment, expected, StringComparison.Ordinal))
            {
                mismatch = "";
                return true;
            }

            mismatch = $"Handle {name} '{segment}' no longer matches the live target's '{expected}'.";
            return false;
        }

        static bool SegmentAgrees(string segment, Guid selected, string name, out string mismatch)
        {
            if (selected == Guid.Empty)
            {
                mismatch = "";
                return true;
            }

            string expected = ShortId.Of(selected);
            if (string.Equals(segment, expected, StringComparison.Ordinal))
            {
                mismatch = "";
                return true;
            }

            mismatch = $"Handle {name} '{segment}' does not match the selector's '{expected}'.";
            return false;
        }
    }
}
