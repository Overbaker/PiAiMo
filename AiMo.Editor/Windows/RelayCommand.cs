// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 命令封装（RelayCommand）
// 评价: 职责清晰
// 建议: 可补充异常捕获与日志
using System.Windows.Input;

namespace AiMo.Editor.Windows
{
    /// <summary>
    /// 无参数命令实现
    /// 实现了ICommand接口，用于WPF命令绑定
    /// </summary>
    class RelayCommand : ICommand
    {
        /// <summary>
        /// 命令可执行状态改变事件
        /// </summary>
        public event EventHandler? CanExecuteChanged;

        /// <summary>
        /// 命令要执行的操作
        /// </summary>
        readonly Action action;

        /// <summary>
        /// 构造函数
        /// </summary>
        /// <param name="action">要执行的命令操作</param>
        public RelayCommand(Action action)
        {
            this.action = action;
        }

        /// <summary>
        /// 判断命令是否可以执行
        /// </summary>
        /// <param name="parameter">命令参数</param>
        /// <returns>总是返回true，表示命令始终可执行</returns>
        public bool CanExecute(object? parameter)
        {
            return true;
        }

        /// <summary>
        /// 执行命令
        /// </summary>
        /// <param name="parameter">命令参数</param>
        public void Execute(object? parameter)
        {
            action.Invoke();
        }
    }

    /// <summary>
    /// 泛型命令实现
    /// 支持带参数的命令执行
    /// </summary>
    /// <typeparam name="T">命令参数类型</typeparam>
    class RelayCommand<T> : ICommand
    {
        /// <summary>
        /// 命令可执行状态改变事件
        /// </summary>
        public event EventHandler? CanExecuteChanged;

        /// <summary>
        /// 命令要执行的操作
        /// </summary>
        readonly Action<T> action;

        /// <summary>
        /// 构造函数
        /// </summary>
        /// <param name="action">要执行的命令操作</param>
        public RelayCommand(Action<T> action)
        {
            this.action = action;
        }

        /// <summary>
        /// 判断命令是否可以执行
        /// </summary>
        /// <param name="parameter">命令参数</param>
        /// <returns>总是返回true，表示命令始终可执行</returns>
        public bool CanExecute(object? parameter)
        {
            return true;
        }

        /// <summary>
        /// 执行命令
        /// </summary>
        /// <param name="parameter">命令参数</param>
        public void Execute(object? parameter)
        {
            if (parameter is T t)
                action.Invoke(t);
        }
    }
}
