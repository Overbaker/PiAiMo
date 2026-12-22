// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Threading;
using AiMo.Common.Transport;

namespace AiMo.Core.Pipeline
{
    /// <summary>
    /// 控制管道服务端的宿主无关部分：监听池、带 ACL 的管道创建、线程根兜底、分帧读写、收尾。
    ///
    /// 两个宿主此前各有一份，`diff` 33 行 —— 其中除了命名空间、线程名与日志文案，
    /// 唯一的实质差异是 <see cref="HandleRequest"/>（帧动词到会话调用的翻译）。
    /// 于是这里把**除它以外的全部**收成一份：那部分承载着三条来之不易的教训，
    /// 分成两份意味着每条都要被记住两次。
    /// </summary>
    public abstract class ControlPipeServerBase : IDisposable
    {
        readonly ControlListenerPool pool = new ControlListenerPool();
        readonly object syncRoot = new object();
        readonly HashSet<NamedPipeServerStream> servers = new HashSet<NamedPipeServerStream>();
        readonly ControlTarget target;
        readonly string threadName;
        readonly string logDescription;

        volatile bool disposed = false;
        bool started = false;

        protected ControlPipeServerBase(ControlTarget target, string threadName, string logDescription)
        {
            this.target = target;
            this.threadName = threadName;
            this.logDescription = logDescription;
        }

        /// <summary>把一帧控制请求翻译成一帧响应。**两个宿主唯一真正不同的地方。**</summary>
        protected abstract string HandleRequest(string request);

        public void Start()
        {
            lock (syncRoot)
            {
                if (started) return;

                started = true;
                for (int i = 0; i < pool.SlotCount; i++)
                {
                    QueueListener();
                }
            }
        }

        void QueueListener()
        {
            if (disposed) return;

            new Thread(RunListener)
            {
                IsBackground = true,
                Name = threadName,
            }.Start();
        }

        /// <summary>
        /// 线程根部兜底(**插件绝不该有能力杀掉 Rhino**)。后台线程上的未处理异常会直接终结宿主进程,
        /// 而方法**内部**的 catch 接不住运行时不兼容:缺失 API 的 `MissingMethodException` 是在 JIT
        /// 目标方法那一刻抛的,此时还没进入方法体,只有在**调用点外层**才拦得下
        /// (真实案例:net48 编译的带 `PipeSecurity` 的 `NamedPipeServerStream` 构造函数在 Rhino 8 的
        /// .NET 8 运行时不存在,插件一启动就把整个 Rhino 带走)。
        /// 兜底后管道起不来,但 Rhino 活着 —— 降级远好过宿主崩溃。
        /// </summary>
        void RunListener()
        {
            try
            {
                ListenOnce();
            }
            catch (Exception ex)
            {
                // 不重排队:起不来通常是环境性的(运行时不兼容、端口被占),重试只会变成崩溃循环。
                Rhino.RhinoApp.WriteLine($"AiMo: {logDescription} listener thread stopped, AiMo features are unavailable. {ex}");
            }
        }

        void ListenOnce()
        {
            NamedPipeServerStream server = null;
            // 本槽位是否已交出替补。**必须保证每个槽位恰好补一个替补** ——
            // 从前只在 accept 成功后补队,于是 Create/WaitForConnection 抛出时槽位直接消失:
            // 监听池只缩不长,4 次失败后控制管道永久失聪(2026-07-26 并发实测复现)。
            bool replaced = false;
            try
            {
                server = CurrentUserPipeSecurity.Create(
                    ControlPipeNames.ForCurrentProcess(target),
                    PipeDirection.InOut,
                    NamedPipeServerStream.MaxAllowedServerInstances,
                    PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous,
                    0, 0);

                RegisterServer(server);
                server.WaitForConnection();

                // accept 成功后立刻补队:处理请求期间仍保持满池。
                if (pool.OnAccepted() == ListenerReplacement.Immediate)
                {
                    replaced = true;
                    QueueListener();
                }

                ProcessRequest(server);
            }
            catch (ObjectDisposedException)
            {
            }
            catch (IOException ex)
            {
                if (!disposed)
                {
                    Rhino.RhinoApp.WriteLine($"AiMo: {logDescription} listener error. {ex}");
                }
            }
            catch (Exception ex)
            {
                if (!disposed)
                {
                    Rhino.RhinoApp.WriteLine($"AiMo: {logDescription} listener error. {ex}");
                }
            }
            finally
            {
                UnregisterServer(server);
                if (server != null)
                {
                    server.Dispose();
                }
                // 走到这里还没补过队 = 本槽位在 accept 之前就失败了。仍须补,否则池子少一个。
                switch (pool.OnSlotFinished(replaced))
                {
                    case ListenerReplacement.AfterBackoff:
                        Thread.Sleep(pool.RetryDelayMilliseconds);
                        QueueListener();
                        break;
                    case ListenerReplacement.GiveUp:
                        Rhino.RhinoApp.WriteLine(
                            $"AiMo: {logDescription} listener pool gave up after repeated startup failures; AiMo is unavailable until Rhino restarts.");
                        break;
                }
            }
                }

        void ProcessRequest(NamedPipeServerStream server)
        {
            string request = PipeFraming.Read(server) ?? "";
            PipeFraming.Write(server, HandleRequest(request));
        }

        void RegisterServer(NamedPipeServerStream server)
        {
            lock (syncRoot)
            {
                if (!disposed) servers.Add(server);
            }
        }

        void UnregisterServer(NamedPipeServerStream server)
        {
            lock (syncRoot)
            {
                if (server != null) servers.Remove(server);
            }
        }

        public void Dispose()
        {
            lock (syncRoot)
            {
                disposed = true;
                pool.MarkDisposed(); // 池子也要知道:否则收尾时还会继续补队
                foreach (NamedPipeServerStream server in servers.ToArray())
                {
                    server.Dispose();
                }
                servers.Clear();
            }
        }
    }
}
