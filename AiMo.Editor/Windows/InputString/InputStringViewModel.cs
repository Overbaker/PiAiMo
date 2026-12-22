// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 视图模型（InputStringViewModel）
// 评价: 结构清晰，绑定友好
// 建议: 可补充异常提示与状态更新
namespace AiMo.Editor.Windows.InputString
{
    internal class InputStringViewModel : ChangeLanguageViewModelBase
    {
        readonly InputStringDialog owner;
        public InputStringViewModel(InputStringDialog ownerWindow) : base()
        {
            owner = ownerWindow;
        }
        string _InputString = "";
        public string InputStringText
        {
            get => _InputString;
            set
            {
                _InputString = value;
                RaisePropertyChanged(nameof(InputStringText));
            }
        }
        public string TitleText => IsEnglish ? owner.TitleEN : owner.TitleCN;
        public string LabelText => IsEnglish ? owner.LabelEN : owner.LabelCN;
        public string CancelButtonText => IsEnglish ? "Cancel" : "取消";
        public string OKButtonText => IsEnglish ? "OK" : "确认";

    }
}
