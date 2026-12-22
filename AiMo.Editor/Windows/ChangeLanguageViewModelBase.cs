// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 视图模型（ChangeLanguageViewModelBase）
// 评价: 结构清晰，绑定友好
// 建议: 可补充异常提示与状态更新
using AiMo.Editor.Entrance;

namespace AiMo.Editor.Windows
{
    /// <summary>
    /// 支持语言切换功能的视图模型基类
    /// 负责管理多语言切换和相关UI更新
    /// </summary>
    class ChangeLanguageViewModelBase : ViewModelBase
    {
        /// <summary>
        /// 切换语言的命令
        /// </summary>
        public RelayCommand ChangeLanguageCommand { get; }

        /// <summary>
        /// 构造函数，初始化语言切换命令
        /// </summary>
        public ChangeLanguageViewModelBase()
        {
            ChangeLanguageCommand = new RelayCommand(SwapLanguage);
        }

        /// <summary>
        /// 存储所有需要响应语言变化的视图模型
        /// </summary>
        readonly HashSet<ViewModelBase> viewModels = new HashSet<ViewModelBase>();

        /// <summary>
        /// 添加需要响应语言变化的视图模型
        /// </summary>
        /// <param name="viewModel">要添加的视图模型</param>
        public void AppendLanguageChangeModel(ViewModelBase viewModel)
        {
            viewModels.Add(viewModel);
        }

        /// <summary>
        /// 更新所有UI窗口的语言显示
        /// </summary>
        public void UpdateAllUIWindows()
        {
            RaisePropertyChanged();
            foreach (var model in viewModels) model.RaisePropertyChanged();
        }

        /// <summary>
        /// 执行语言切换操作
        /// </summary>
        void SwapLanguage()
        {
            AiMo.Compile.Localization.Local.SwapLanguage();
            AiMoProgram.Instance.UpdateAllWindowState();
            OnLanguageChanged?.Invoke(this, EventArgs.Empty);
        }

        /// <summary>
        /// 语言改变事件
        /// </summary>
        public event EventHandler? OnLanguageChanged;

        /// <summary>
        /// 语言按钮显示文本
        /// </summary>
        public string LanguageButtonText => IsEnglish ? "EN" : "CN";

        /// <summary>
        /// 当前是否为英文环境
        /// </summary>
        protected bool IsEnglish => !AiMo.Compile.Localization.Local.RunningInChinese;
    }
}
