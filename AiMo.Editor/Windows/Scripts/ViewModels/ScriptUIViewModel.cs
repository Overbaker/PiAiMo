// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 视图模型（ScriptUIViewModel）
// 评价: 结构清晰，绑定友好
// 建议: 可补充异常提示与状态更新
using System.Windows;

namespace AiMo.Editor.Windows.Scripts.ViewModels
{
    class ScriptUIViewModel(Window owner) : UIViewModelBase(owner)
    {
        bool _CompileOnly = false;
        public bool CompileOnly
        {
            set
            {
                _CompileOnly = value;
                RaisePropertyChanged(nameof(RunButtonText));
            }
        }
        public string CommandLibraryButtonText => IsEnglish ? "📚 Command Library" : "📚 命令库";
        public string RunButtonText =>
                _CompileOnly ?
                    (IsEnglish ? "▶ Compile Dll" : "▶ 编译 Dll") :
                    (IsEnglish ? "▶ Run" : "▶ 运行代码")
                ;
        public string OpenPathToolTip => IsEnglish ? "Click to show current code file in folder." : "点击以在文件夹中显示当前代码文件";
    }
}
