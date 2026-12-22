// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Pipe 调试输出聚合器，批量发送日志给客户端。
// 评价: 使用队列与批处理降低通信频率。
// 建议: 可加入最大队列长度与丢弃策略，避免内存膨胀。
using AiMo.Common.Abstractions;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 作为当前执行代码调用的Printer，使用Pipeline Server传输给对应的Client
    /// </summary>
    class PipePrinter : IDebugPrinter, IDisposable
    {
        readonly PipeServer pipe;
        static readonly double timeSpanSeconds = 0.2;
        static readonly int maxSendLine = 100;
        static readonly long timeSpanTick = TimeSpan.FromSeconds(timeSpanSeconds).Ticks;
        readonly BlockingCollection<string> printQueue = new BlockingCollection<string>();
        readonly Task printTask;
        readonly CancellationTokenSource cancellationTokenSource = new CancellationTokenSource();
        readonly List<string> batch = new List<string>();
        readonly object batchLock = new object();
        public PipePrinter(PipeServer pipe)
        {
            this.pipe = pipe;
            printTask = Task.Run(() => ProcessPrintQueue(cancellationTokenSource.Token));
        }
        public void SendRest()
        {
            while (printQueue.TryTake(out string item))
            {
                batch.Add(item);
            }
            lock (batchLock)
            {
                if (batch.Count > 0)
                {
                    string[] output = batch.ToArray();
                    batch.Clear();
                    PrintBatch(output);
                }
            }
        }

        // 后台批处理发送，减少频繁 IO
        void ProcessPrintQueue(CancellationToken token)
        {
try
            {
                DateTime lastSendTime = DateTime.Now;
                foreach (string content in printQueue.GetConsumingEnumerable(token))
                {
                    lock (batchLock)
                    {
                        batch.Add(content);
                        DateTime now = DateTime.Now;
                        if ((now - lastSendTime).Ticks > timeSpanTick)
                        {
                            string[] output = batch.ToArray();
                            batch.Clear();
                            PrintBatch(output);
                            lastSendTime = now;
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
                // Handle the case when the operation is canceled
            }
        }

        void PrintBatch(string[] batch)
        {
            string content = "";
            if (batch.Length > maxSendLine)
            {
                batch = batch.Skip(batch.Length - maxSendLine).ToArray();
            }
            foreach (string text in batch)
            {
                content += "\r\n    " + text;
            }
            pipe.SendDebugText(content);
        }

        public void PrintDebug(string text)
        {
            printQueue.Add(text);
        }
        public void Dispose()
        {
            cancellationTokenSource.Cancel();
            printQueue.CompleteAdding();
            printTask.Wait();
            cancellationTokenSource.Dispose();
            printQueue.Dispose();
        }
    }
}



