// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 端点只保留对象身份与端口名，避免把整棵对象描述复制进每条连线；端口名也比列表位置更能跨采集源保持稳定。
    /// </summary>
    public sealed class Endpoint
    {
        public Guid ObjectId { get; set; }

        public string PortName { get; set; } = "";
    }

    /// <summary>连线独立于端口描述存放，使调用方一次读取两个扁平数组就能重建拓扑。</summary>
    public sealed class Wire
    {
        public Endpoint From { get; set; } = new Endpoint();

        public Endpoint To { get; set; } = new Endpoint();
    }

    /// <summary>来源端点保留在端口事实里，在线与归档采集器因而能共用同一份无宿主依赖的形状。</summary>
    public sealed class PortInfo
    {
        public string Name { get; set; } = "";

        public string NickName { get; set; } = "";

        public string TypeName { get; set; } = "";

        public Endpoint[] Sources { get; set; } = Array.Empty<Endpoint>();
    }

    /// <summary>画布对象只携带可序列化事实，采集器持有的活对象不得越过线程与进程边界。</summary>
    public sealed class WireObject
    {
        /// <summary>文档内的实例身份；同一种对象放置两次时仍须能区分二者。</summary>
        public Guid Id { get; set; }

        /// <summary>对象种类的稳定身份；它与实例身份回答不同问题，不能互相替代。</summary>
        public Guid ComponentGuid { get; set; }

        /// <summary>
        /// 空 Guid 只表示归档没有记录库归属，绝不表示“原生”；部分由宿主内置登记的求解器也没有库记录。
        /// </summary>
        public Guid LibraryId { get; set; }

        public string Name { get; set; } = "";

        public string Kind { get; set; } = "";

        public string Category { get; set; } = "";

        public string SubCategory { get; set; } = "";

        public float X { get; set; }

        public float Y { get; set; }

        public PortInfo[] Inputs { get; set; } = Array.Empty<PortInfo>();

        public PortInfo[] Outputs { get; set; } = Array.Empty<PortInfo>();
    }

    /// <summary>
    /// 完整计数与截断标记跟随扁平集合一起返回；调用方因此不会把“因预算省略”误判成画布本来就没有对象或连线。
    /// </summary>
    public sealed class WireGraphResult
    {
        public string Source { get; set; } = "";

        public WireObject[] Objects { get; set; } = Array.Empty<WireObject>();

        public Wire[] Wires { get; set; } = Array.Empty<Wire>();

        public int TotalObjectCount { get; set; }

        public int TotalWireCount { get; set; }

        public bool Truncated { get; set; }

        /// <summary>空值与不可得是两件事；显式路径让调用方能够可靠地区分二者。</summary>
        public string[] UnavailableFields { get; set; } = Array.Empty<string>();
    }

    /// <summary>字符串常量避免在线与归档两条 lane 因各自发明名称而漂移。</summary>
    public static class WireGraphSource
    {
        public const string LiveDocument = "LiveDocument";

        public const string ArchiveFile = "ArchiveFile";
    }

    /// <summary>分类只表达对象在画布上的结构角色，不从类别或库归属推断出处。</summary>
    public static class WireObjectKind
    {
        public const string Slider = "Slider";

        public const string Component = "Component";

        public const string Param = "Param";

        public const string Other = "Other";
    }
}
