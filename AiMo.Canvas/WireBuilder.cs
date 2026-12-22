// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 一项输入端口及其来源。形状里没有接收者集合，调用方因而无法要求构建器再从反方向发射同一条线。
    /// </summary>
    public sealed class InputPortSources
    {
        public Endpoint InputPort { get; set; } = new Endpoint();

        public Endpoint[] Sources { get; set; } = Array.Empty<Endpoint>();
    }

    /// <summary>只消费输入端口的来源集合，从 API 面固定每条连接唯一的发射方向。</summary>
    public static class WireBuilder
    {
        public static Wire[] Build(InputPortSources[] inputPorts)
        {
            if (inputPorts == null) throw new ArgumentNullException(nameof(inputPorts));

            var wires = new List<Wire>();
            var seen = new HashSet<(Guid FromId, string FromPort, Guid ToId, string ToPort)>();

            foreach (InputPortSources input in inputPorts)
            {
                if (input == null) throw new ArgumentException("Input-port entries must not be null.", nameof(inputPorts));
                if (input.InputPort == null) throw new ArgumentException("An input port must have an endpoint.", nameof(inputPorts));
                if (input.Sources == null) throw new ArgumentException("An input port must have a sources collection.", nameof(inputPorts));

                Guid toId = input.InputPort.ObjectId;
                string toPort = input.InputPort.PortName ?? "";
                foreach (Endpoint source in input.Sources)
                {
                    if (source == null) throw new ArgumentException("Source entries must not be null.", nameof(inputPorts));

                    string fromPort = source.PortName ?? "";
                    if (!seen.Add((source.ObjectId, fromPort, toId, toPort))) continue;

                    wires.Add(new Wire
                    {
                        From = new Endpoint { ObjectId = source.ObjectId, PortName = fromPort },
                        To = new Endpoint { ObjectId = toId, PortName = toPort },
                    });
                }
            }

            Wire[] result = wires.ToArray();
            WireGraphOrdering.SortWires(result);
            return result;
        }
    }
}
