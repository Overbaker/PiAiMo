// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO.Pipes;
using System.Threading;
using AiMo.Common.Transport;

namespace AiMo.Core.Pipeline
{
    /// <summary>
    /// 会话执行管道服务端的宿主无关部分：管道创建与命名、连接超时看门狗、线程根兜底、
    /// 分帧收发循环、串行写、收尾。
    ///
    /// 两个宿主此前各有一份，`diff` 132 行 —— 但其中真正不同的只有
    /// <see cref="Handle"/>（一帧执行消息怎么落到宿主的执行路径上）与各自持有的宿主上下文。
    /// 收发循环那一段承载的教训与控制管道同源：线程根的 catch 必须在**调用点外层**，
    /// 因为 JIT 期抛的 `MissingMethodException` 进不了方法体。
    ///
    /// **不在这里暴露 `Disconnected` 事件**：两个宿主的订阅方都按各自的具体类型接收，
    /// 把事件提到基类会强迫它们改签名并在处理器里向下转型 —— 为一次合并去动调用方，不划算。
    /// 基类只在断开时调 <see cref="OnDisconnected"/>，由派生类抛自己那份类型化事件。
    /// </summary>
    public abstract class SessionPipeServerBase : IDisposable
    {
        /// <summary>连接看门狗：一分钟内没人连上就把管道拆掉，不留悬挂的服务端实例。</summary>
        const int ConnectTimeoutMilliseconds = 60_000;

        readonly object sendLock = new object();
        readonly string logDescription;

        bool disposed;

        protected SessionPipeServerBase(string pipeNamePrefix, string logDescription)
        {
            CurrentServerName = pipeNamePrefix + Guid.NewGuid().ToString();
            Server = CurrentUserPipeSecurity.Create(CurrentServerName, PipeDirection.InOut);
            this.logDescription = logDescription;
        }

        protected NamedPipeServerStream Server { get; }

        public string CurrentServerName { get; }

        public bool Connected => Server.IsConnected;

        protected bool IsDisposed => disposed;

        /// <summary>一帧执行消息如何落到宿主的执行路径上。**两个宿主唯一真正不同的地方。**</summary>
        protected abstract void Handle(ExecutionPipeMessage message);

        /// <summary>断开通知。派生类在此抛自己那份类型化事件。</summary>
        protected virtual void OnDisconnected()
        {
        }

        /// <summary>随管道一起释放的宿主侧资源（Rhino 侧的打印器）。</summary>
        protected virtual void DisposeCore()
        {
        }

        public void StartServer()
        {
            new Thread(RunServer).Start();
        }

        /// <summary>
        /// 线程根部兜底(**插件绝不该有能力杀掉 Rhino**)。后台线程上的未处理异常会直接终结宿主进程,
        /// 而方法**内部**的 catch 接不住运行时不兼容:缺失 API 的 `MissingMethodException` 是在 JIT
        /// 目标方法那一刻抛的,此时还没进入方法体,只有在**调用点外层**才拦得下。
        /// </summary>
        void RunServer()
        {
            try
            {
                Serve();
            }
            catch (Exception ex)
            {
                // 不重排队:起不来通常是环境性的,重试只会变成崩溃循环。
                Rhino.RhinoApp.WriteLine(
                    $"AiMo: {logDescription} server thread stopped, AiMo features are unavailable. {ex}");
            }
        }

        void Serve()
        {
            try
            {
                using (var connectTimer = new Timer(_ =>
                {
                    if (!Server.IsConnected && !disposed)
                    {
                        try { Server.Dispose(); } catch { }
                    }
                }, null, ConnectTimeoutMilliseconds, Timeout.Infinite))
                {
                    Server.WaitForConnection();
                    connectTimer.Change(Timeout.Infinite, Timeout.Infinite);
                }

                while (true)
                {
                    string frame = PipeFraming.Read(Server);
                    if (frame == null)
                    {
                        break;
                    }
                    if (!ExecutionPipeProtocol.TryParse(frame, out ExecutionPipeMessage message))
                    {
                        // v2 不双读旧格式:畸形帧即断会话,不猜意图。
                        break;
                    }
                    Handle(message);
                }
            }
            catch (Exception ex)
            {
                if (!disposed)
                {
                    Rhino.RhinoApp.WriteLine($"AiMo: {logDescription} disconnected unexpectedly. {ex}");
                }
            }
            finally
            {
                // 收尾只在这里做一次。先前 Rhino 侧在 catch 里也调了一次 Dispose ——
                // 幂等之后无害，但两个收尾点意味着"哪一个才是真正的收尾"取决于走了哪条路径。
                Dispose();
                OnDisconnected();
            }
        }

        protected void SendOneLine(string content)
        {
            lock (sendLock)
            {
                PipeFraming.Write(Server, content);
            }
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;

            try { DisposeCore(); } catch { }
            try
            {
                Server.Close();
                Server.Dispose();
            }
            catch { }
        }
    }
}
