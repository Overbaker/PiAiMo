// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 视图模型（UIViewModelBase）
// 评价: 结构清晰，绑定友好
// 建议: 可补充异常提示与状态更新
using AiMo.Editor.Entrance;
using AiMo.Compile.Localization;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace AiMo.Editor.Windows
{
    /// <summary>
    /// UI视图模型基类
    /// 提供窗口管理、命令绑定、字体控制、信息显示等通用功能
    /// </summary>
    class UIViewModelBase : ChangeLanguageViewModelBase
    {

        SolidColorBrush _ThemeColor = Brushes.Gray;
        public SolidColorBrush ThemeColor
        {
            get => _ThemeColor;
            set
            {
                _ThemeColor = value;
                RaisePropertyChanged(nameof(ThemeColor));
            }
        }

        #region 标题相关属性


        string _TitlePrefix = "AiMo";

        /// <summary>
        /// 标题前缀
        /// </summary>
        public string TitlePrefix
        {
            get => _TitlePrefix;
            set
            {
                _TitlePrefix = value;
                RaisePropertyChanged(nameof(Title));
            }
        }

        /// <summary>
        /// 完整窗口标题
        /// </summary>
        public string Title => TitlePrefix;

        string titleSuffix = "";

        /// <summary>
        /// 标题后缀
        /// </summary>
        public string TitleSuffix
        {
            get => titleSuffix;
            set
            {
                titleSuffix = value;
                RaisePropertyChanged(nameof(TitleSuffix));
            }
        }

        #endregion

        readonly Window owner;

        /// <summary>
        /// 构造函数
        /// </summary>
        /// <param name="owner">所属的窗口对象</param>
        public UIViewModelBase(Window owner) : base()
        {
            this.owner = owner;

            // 初始化窗口控制命令
            MinimizeCommand = new RelayCommand(() =>
            {
                if (owner.WindowState != WindowState.Minimized)
                {
                    owner.WindowState = WindowState.Minimized;
                }
            });

            MaxmizeCommand = new RelayCommand(() =>
            {
                if (owner.WindowState == WindowState.Maximized)
                {
                    owner.WindowState = WindowState.Normal;
                }
                else owner.WindowState = WindowState.Maximized;
            });

            CloseCommand = new RelayCommand(owner.Close);

            PingCommand = new RelayCommand(() =>
            {
                owner.Topmost = !owner.Topmost;
                SwapImageSource(owner.Topmost);
            });

            InformationCommand = new RelayCommand(InformationButtonClicked);

            _ImageSource = GetImageSource(false);
        }

        #region 命令定义

        /// <summary>
        /// 最小化窗口命令
        /// </summary>
        public RelayCommand MinimizeCommand { get; }

        /// <summary>
        /// 最大化/还原窗口命令
        /// </summary>
        public RelayCommand MaxmizeCommand { get; }

        /// <summary>
        /// 关闭窗口命令
        /// </summary>
        public RelayCommand CloseCommand { get; }

        /// <summary>
        /// 置顶窗口命令
        /// </summary>
        public RelayCommand PingCommand { get; }

        /// <summary>
        /// 信息按钮命令
        /// </summary>
        public RelayCommand InformationCommand { get; }

        #endregion

        #region 字体控制

        /// <summary>
        /// 最小字体大小
        /// </summary>
        public const double MinimumFontSize = 8;

        /// <summary>
        /// 最大字体大小
        /// </summary>
        public const double MaximumFontSize = 72;

        /// <summary>
        /// 验证字体大小是否在有效范围内
        /// </summary>
        /// <param name="value">要验证的字体大小</param>
        /// <returns>是否有效</returns>
        public static bool IsValidFontSize(double value) => value >= MinimumFontSize && value <= MaximumFontSize;

        private double _textFontSize = 12;

        /// <summary>
        /// 字体家族
        /// 根据语言环境选择不同的字体
        /// </summary>
        public string FontFamily => IsEnglish ? "Segoe UI" : "Microsoft Yahei";

        /// <summary>
        /// 文本字体大小
        /// </summary>
        public double TextFontSize
        {
            get => _textFontSize;
            set
            {
                if (!IsValidFontSize(value))
                {
                    return;
                }

                _textFontSize = value;
                RaisePropertyChanged(nameof(TextFontSize));
            }
        }

        /// <summary>
        /// 鼠标滚轮改变字体大小
        /// 按住Ctrl键滚动鼠标滚轮可以调整字体大小
        /// </summary>
        /// <param name="sender">事件发送者</param>
        /// <param name="args">鼠标滚轮事件参数</param>
        public void MouseWheelChangeSize(object? sender, MouseWheelEventArgs args)
        {
            if (Keyboard.Modifiers == ModifierKeys.Control)
            {
                TextFontSize += args.Delta > 0 ? 1 : -1;
                args.Handled = true;
            }
        }

        #endregion

        #region 信息通知功能

        /// <summary>
        /// 信息按钮点击处理
        /// 根据当前信息状态显示不同的对话框
        /// </summary>
        protected virtual void InformationButtonClicked()
        {
            if (Notices.Attentions.HasAttention)
            {
                // 显示关注信息
                var re = MessageBox.Show(owner, Notices.Attentions.AttentionContent + Environment.NewLine + Environment.NewLine + Local.Get("Do you want to keep showing this attention?"),
                    Local.Get("!! ATTENTION !!"), MessageBoxButton.YesNoCancel);
                if (re == MessageBoxResult.No)
                {
                    Notices.Attentions.CloseCurrentAttention();
                    CurrentInformationState = InformationState.None;
                }
            }
        }

        /// <summary>
        /// 更新关注状态
        /// 根据服务器状态设置当前信息状态
        /// </summary>
        public void UpdateAttention()
        {
            if (Notices.Attentions.HasAttention)
            {
                CurrentInformationState = InformationState.Information;
            }
            else CurrentInformationState = InformationState.None;
        }

        InformationState m_CurrentInformationState = InformationState.None;

        /// <summary>
        /// 当前信息状态
        /// </summary>
        public InformationState CurrentInformationState
        {
            get 
            {
                UpdateAttention();
                return m_CurrentInformationState;
            }
            set
            {
                if (m_CurrentInformationState!= value)
                {
                    m_CurrentInformationState = value;
                    RaisePropertyChanged(nameof(InformationVisibility));
                    RaisePropertyChanged(nameof(InformationText));
                }
            }
        }

        /// <summary>
        /// 信息显示可见性
        /// 根据信息状态决定是否显示信息图标
        /// </summary>
        public Visibility InformationVisibility
        {
            get
            {
                switch (m_CurrentInformationState)
                {
                    case InformationState.Information:
                    case InformationState.NewVersion:
                        return Visibility.Visible;
                    default:
                        return Visibility.Collapsed;
                }
            }
        }

        /// <summary>
        /// 信息提示文本
        /// 根据当前信息状态返回相应的提示文本
        /// </summary>
        public string InformationText
        {
            get
            {
                switch (CurrentInformationState)
                {
                    case InformationState.Information:
                        return IsEnglish ? "Information" : "通知";
                    case InformationState.NewVersion:
                        return IsEnglish ? "Find New Version" : "发现新版本";
                    default:
                        return "";
                }
            }
        }

        #endregion

        #region 置顶功能

        ImageSource _ImageSource;

        /// <summary>
        /// 置顶按钮图标
        /// </summary>
        public ImageSource ImageSource
        {
            get => _ImageSource;
            set
            {
                _ImageSource = value;
                RaisePropertyChanged(nameof(ImageSource));
            }
        }

        /// <summary>
        /// 切换置顶图标
        /// </summary>
        /// <param name="pinged">是否已置顶</param>
        void SwapImageSource(bool pinged)
        {
            ImageSource = GetImageSource(pinged);
        }

        /// <summary>
        /// 获取置顶图标
        /// </summary>
        /// <param name="pinged">是否已置顶</param>
        /// <returns>对应的图标</returns>
        DrawingImage GetImageSource(bool pinged)
        {
            DrawingImage image = pinged ? (DrawingImage)Application.Current.Resources["PingOn"] : (DrawingImage)Application.Current.Resources["PingOff"];
            return image;
        }

        #endregion
    }
}
