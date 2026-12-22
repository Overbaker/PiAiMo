// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Xml;
using GH_IO.Serialization;

namespace AiMo.GhArchive
{
    /// <summary>归档的两种存盘形态。扩展名是唯一判据，内容嗅探留给后续需要时再加。</summary>
    public enum GhArchiveFormat
    {
        Binary,

        Xml,
    }

    /// <summary>
    /// 把 <c>.gh</c> / <c>.ghx</c> 读成 GH_IO 的 chunk 树。
    ///
    /// 只依赖 <c>GH_IO</c>，不触碰 RhinoCommon 与 Grasshopper 主程序集，因而能在完全没有 Rhino 的机器上跑——
    /// 这条性质由 <c>GhArchiveReaderTests</c> 断言两个程序集均未加载来守住，不是靠约定。
    /// </summary>
    public static class GhArchiveReader
    {
        /// <summary>
        /// ⛔ 不要改用 GH_IO 的文件助手。它们会拉进 <c>System.Windows.Forms</c>，
        /// 在非 Windows 上直接 <c>FileNotFoundException</c>（已实测）。自己读字节再喂给反序列化是唯一可跨平台的路。
        /// 仓内有一条守卫扫源码，防止后来者"顺手改回去"。
        /// </summary>
        public static GH_Archive Read(byte[] bytes, GhArchiveFormat format)
        {
            if (bytes == null) throw new ArgumentNullException(nameof(bytes));

            var archive = new GH_Archive();
            bool parsed;
            try
            {
                try
                {
                    parsed = Deserialize(archive, bytes, format);
                }
                catch (Exception gdi) when (IsGdiPlusUnavailable(gdi))
                {
                    // 12.4（← I12）：GH_IO 读位图项（缩略图、自定义图标）时当场 `new Bitmap(stream)`，
                    // 缺 libgdiplus（或宿主没开 System.Drawing.EnableUnixSupport）就整份归档读失败。
                    // 本库**没有任何消费方读位图**，于是只在这条失败路径上把位图项去掉再读一次：
                    // 有库时走不到这里，结果逐字不变；缺库时拓扑 / 接口 / 清单照常读出，位图项不存在。
                    archive = new GH_Archive();
                    parsed = Deserialize(archive, WithoutBitmaps(bytes, format), format);
                }
            }
            catch (Exception failure) when (failure is not OutOfMemoryException)
            {
                // GH_IO 遇到坏字节**不是**返回 false,而是让内部 BinaryReader 的异常穿出来
                // (实测:四个字节的垃圾 → EndOfStreamException,栈在 GH_Chunk.Read)。
                // 类型没有约定、也不止一种,所以在这里一次收敛成同一个,
                // 免得每个调用方各自去猜 GH_IO 内部会冒出什么。
                throw new InvalidDataException(
                    $"Not a readable Grasshopper archive ({format}, {bytes.Length} bytes).", failure);
            }

            if (!parsed || archive.GetRootNode == null)
            {
                throw new InvalidDataException(
                    $"Not a readable Grasshopper archive ({format}, {bytes.Length} bytes).");
            }

            return archive;
        }

        static bool Deserialize(GH_Archive archive, byte[] bytes, GhArchiveFormat format) =>
            format == GhArchiveFormat.Xml
                ? archive.Deserialize_Xml(DecodeText(bytes))
                : archive.Deserialize_Binary(bytes);

        /// <summary>
        /// 失败链上是否是「GDI+ 不可用」：缺 native 库（<see cref="DllNotFoundException"/>，常包在
        /// <c>Gdip</c> 的 <see cref="TypeInitializationException"/> 里）或宿主没开 Unix 支持开关
        /// （<see cref="PlatformNotSupportedException"/>）。坏位图字节（有库时的 <see cref="ArgumentException"/>）
        /// **不算** —— 那种归档照旧报读不了，有库时的行为不因本降级改变。
        /// </summary>
        static bool IsGdiPlusUnavailable(Exception failure)
        {
            for (Exception? current = failure; current != null; current = current.InnerException)
            {
                if (current is DllNotFoundException || current is PlatformNotSupportedException) return true;
                if (current is TypeInitializationException init
                    && (init.TypeName ?? "").StartsWith("System.Drawing", StringComparison.Ordinal)) return true;
            }
            return false;
        }

        /// <summary>同一份归档去掉位图项。只在 GDI+ 不可用的降级路径上用。</summary>
        static byte[] WithoutBitmaps(byte[] bytes, GhArchiveFormat format) =>
            format == GhArchiveFormat.Xml
                ? Encoding.UTF8.GetBytes(XmlWithoutBitmaps(DecodeText(bytes)))
                : BinaryWithoutBitmaps(bytes);

        const int BitmapTypeCode = 37; // GH_Types.gh_drawing_bitmap

        /// <summary>
        /// XML 形态：位图项没有「空位图」写法（GH_IO 读 XML 位图时无条件 <c>new Bitmap</c>），只能整项移除。
        /// chunk 读取按子节点逐个收 item，不核对 <c>count</c> 属性，故移除后无需改计数。
        /// </summary>
        static string XmlWithoutBitmaps(string xml)
        {
            var document = new XmlDocument { PreserveWhitespace = true, XmlResolver = null };
            document.LoadXml(xml);
            XmlNodeList? bitmaps = document.SelectNodes(
                $"//items/item[@type_code='{BitmapTypeCode.ToString(CultureInfo.InvariantCulture)}']");
            if (bitmaps != null)
            {
                foreach (XmlNode item in bitmaps.Cast<XmlNode>().ToList()) item.ParentNode?.RemoveChild(item);
            }
            return document.OuterXml;
        }

        /// <summary>
        /// 二进制形态：按 GH_IO 的 chunk / item 布局走一遍（chunk = 名、序号、item 数、子 chunk 数；
        /// item = 名、序号、类型码、按类型定长或带长度前缀的数据），把每个位图项的数据换成 GH_IO 自己认的
        /// 「空位图」哨兵（16 字节 Guid <c>05DDBE92-…</c>，读出为 null、不碰 GDI+）。其余字节原样拷贝。
        /// 布局与 GH_IO 8.0.23304.9001 的 <c>GH_Chunk.Read</c> / <c>GH_Item.ReadBinaryData</c> 逐项对应；
        /// 遇到未知类型码即放弃（抛出，由上层收敛成 InvalidDataException），不去猜长度。
        /// </summary>
        static byte[] BinaryWithoutBitmaps(byte[] bytes)
        {
            // 与 Deserialize_Binary 同一条规则：能解压就解压，解不了就当未压缩数据。
            byte[] data;
            try { data = GH_Compression.Decompress(bytes); }
            catch (Exception) { data = bytes; }

            using var output = new MemoryStream(data.Length);
            using (var reader = new BinaryReader(new MemoryStream(data, writable: false)))
            {
                long copied = 0;
                CopyChunk(reader, data, output, ref copied);
                output.Write(data, (int)copied, data.Length - (int)copied);
            }
            // 重新压缩：交回去的仍是 Deserialize_Binary 认得的形态，不依赖它对未压缩数据的容错。
            return GH_Compression.Compress(output.ToArray());
        }

        static readonly byte[] NullBitmapSentinel = new Guid("05DDBE92-9D27-4AD1-9C68-E8535CF3A55A").ToByteArray();

        static void CopyChunk(BinaryReader reader, byte[] data, MemoryStream output, ref long copied)
        {
            reader.ReadString();
            reader.ReadInt32();
            int items = reader.ReadInt32();
            int chunks = reader.ReadInt32();
            for (int i = 0; i < items; i++)
            {
                reader.ReadString();
                reader.ReadInt32();
                int type = reader.ReadInt32();
                if (type != BitmapTypeCode)
                {
                    SkipItemData(reader, type);
                    continue;
                }

                long start = reader.BaseStream.Position;
                int length = reader.ReadInt32();
                reader.BaseStream.Seek(length, SeekOrigin.Current);
                output.Write(data, (int)copied, (int)(start - copied));
                output.Write(BitConverter.GetBytes(NullBitmapSentinel.Length), 0, 4);
                output.Write(NullBitmapSentinel, 0, NullBitmapSentinel.Length);
                copied = reader.BaseStream.Position;
            }
            for (int j = 0; j < chunks; j++) CopyChunk(reader, data, output, ref copied);
        }

        static void SkipItemData(BinaryReader reader, int type)
        {
            int size = type switch
            {
                1 or 2 => 1,                               // bool, byte
                3 or 5 or 36 => 4,                         // int32, single, color
                4 or 6 or 8 => 8,                          // int64, double, date
                30 or 31 or 32 or 33 => 8,                 // point, pointf, size, sizef
                7 or 9 or 34 or 35 or 50 or 60 => 16,      // decimal, guid, rectangle(f), point2d, interval1d
                80 => 12,                                  // version
                51 => 24,                                  // point3d
                52 or 61 => 32,                            // point4d, interval2d
                70 or 71 => 48,                            // line, boundingbox
                72 => 72,                                  // plane
                10 => -1,                                  // string
                20 => -2,                                  // bytearray
                21 => -3,                                  // doublearray
                _ => throw new InvalidDataException($"Unknown GH item type code {type}."),
            };
            if (size == -1) { reader.ReadString(); return; }
            if (size == -2) { size = reader.ReadInt32(); }
            else if (size == -3) { size = Math.Max(0, reader.ReadInt32()) * 8; }
            if (size < 0 || reader.BaseStream.Position + size > reader.BaseStream.Length)
            {
                throw new EndOfStreamException("GH item data runs past the end of the archive.");
            }
            reader.BaseStream.Seek(size, SeekOrigin.Current);
        }

        /// <summary>
        /// ⛔ 不要退回 <c>Encoding.UTF8.GetString(bytes)</c>。GH 存出来的 <c>.ghx</c> **带 UTF-8 BOM**（实测），
        /// 那个写法会把 BOM 原样留在串首，<c>XmlReader</c> 于是在
        /// "Data at the root level is invalid. Line 1, position 1" 报错——看着像文件损坏，其实只多了三个字节。
        /// <c>StreamReader</c> 认 BOM，顺带也认非 UTF-8 的编码声明。
        /// </summary>
        static string DecodeText(byte[] bytes)
        {
            using var stream = new MemoryStream(bytes);
            using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
            return reader.ReadToEnd();
        }

        /// <summary>
        /// 校验放在这里而不是只放在操作层，是为了让 fail-closed **无法被绕过**：
        /// 只要有一条路径不经校验就能读文件，那条路径迟早会被人当成"更直接的入口"用上。
        /// </summary>
        public static GH_Archive ReadFile(string filePath)
        {
            string validated = GhArchivePath.Validate(filePath);

            return Read(File.ReadAllBytes(validated), DetectFormat(validated));
        }

        public static GhArchiveFormat DetectFormat(string filePath)
        {
            if (filePath == null) throw new ArgumentNullException(nameof(filePath));

            return string.Equals(Path.GetExtension(filePath), ".ghx", StringComparison.OrdinalIgnoreCase)
                ? GhArchiveFormat.Xml
                : GhArchiveFormat.Binary;
        }
    }
}
