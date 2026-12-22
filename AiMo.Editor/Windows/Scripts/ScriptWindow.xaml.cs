// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 窗口逻辑（ScriptWindow.xaml）
// 评价: 界面职责明确
// 建议: 可增加异常提示与状态控制
using AiMo.Common.Execution;
using AiMo.Common.Abstractions;
using AiMo.Compile.CodeScripts;
using AiMo.Editor.Entrance;
using AiMo.Editor.MainActions;
using AiMo.Compile.Mode;
using AiMo.Editor.MainActions.ScriptActions;
using AiMo.Editor.MainActions.ScriptActions.SubActions;
using AiMo.Editor.Windows.Scripts.ViewModels;
using AiMo.Editor.Windows.Themes;
using Microsoft.CodeAnalysis;
using Microsoft.VisualStudio.Threading;
using RoslynPad.Roslyn;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using AiMo.Editor.CodeScripts;
namespace AiMo.Editor.Windows.Scripts
{
    /// <summary>
    /// Interaction logic for ScriptWindow.xaml
    /// </summary>
    partial class ScriptWindow : Window, IAiMoWindow
    {
        readonly ScriptViewModel m_ViewModel;
        readonly ScriptManager scriptManager;
        readonly ActionsController actions;
        // 标记编辑器是否完全初始化完成
        private bool _editorFullyInitialized = false;
        // 用于防止重复初始化
        private bool _isInitializing = false;
        public ScriptWindow(ScriptManager scriptManager)
        {
            this.scriptManager = scriptManager;
            InitializeComponent();
            actions = new ActionsController(Editor, scriptManager, this);
            m_ViewModel = new ScriptViewModel(this, actions, RenameDialog);
            DataContext = m_ViewModel;
            SetCompileMode(scriptManager.CompileMode);
            // 一开始默认都是 AiMoScript，除非后期修改，或者Read了一个已有的
            scriptManager.CompileModeChanged += SetCompileMode;
            // 只注册不依赖文档内容的基础事件
            RegisterBasicEvents();
        }
        public void SetCompileMode(ScriptComplileMode scriptMode)
        {
            ExecuterMode executerMode = AiMoProgram.Instance.AiMoExecuterMode;
            if (scriptMode == ScriptComplileMode.Unset)
            {
                MessageBox.Show("Debug Error: SetCompileMode is Unset");
            }
            int caseNumber = (int)scriptMode + (int)executerMode;
            switch (caseNumber)
            {
                // Rhino 模式下 匹配了 Rhino 代码
                case (int)ExecuterMode.Rhino + (int)ScriptComplileMode.RhinoScript:
                    m_ViewModel.ScriptUI.ThemeColor = new SolidColorBrush(Color.FromRgb(22, 27, 34));
                    m_ViewModel.ScriptUI.TitlePrefix = "AiMo";
                    m_ViewModel.ScriptUI.CompileOnly = false;
                    break;
                // GH 模式下匹配了 GH 代码
                case (int)ExecuterMode.Grasshopper + (int)ScriptComplileMode.GrasshopperScript:
                    m_ViewModel.ScriptUI.ThemeColor = new SolidColorBrush(Color.FromRgb(42, 66, 61));
                    m_ViewModel.ScriptUI.TitlePrefix = "AiMo GH";
                    m_ViewModel.ScriptUI.CompileOnly = false;
                    break;
                // 仅编译模式
                default:
                    // 没有Rhino连接
                    // 只能编译
                    m_ViewModel.ScriptUI.ThemeColor = new SolidColorBrush(Color.FromRgb(40, 40, 40));
                    m_ViewModel.ScriptUI.TitlePrefix = "Compiler";
                    m_ViewModel.ScriptUI.CompileOnly = true;
                    break;
            }
        }
        public async void InitializeEditor()
        {
            // 防止重复初始化
            if (_isInitializing)
                return;
            _isInitializing = true;
            try
            {
                Editor.Focus();
                Editor.TextArea.Options.IndentationSize = 4;
                Editor.TextArea.Options.ConvertTabsToSpaces = true;
                string workingDirectory = Directory.GetCurrentDirectory();
                RoslynHostReferences hostReferences = RoslynHostReferences.NamespaceDefault.With(references: scriptManager.AllReferences);
                // 在初始化RoslynHost之前先禁用事件处理
                UnregisterDocumentEvents();
                // 获取当前代码文本
                string currentCode = scriptManager.CurrentCodeText();
                // https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/
                RoslynHost scriptsHost = new CustomRoslynHost(hostReferences, ["CS1701", "CS1702", "CS7011", "CS8097", "IDE0090", "IDE0028", "IDE0290", "IDE0300", "IDE0301", "IDE0305", "CA1822"]);
                Editor.RefreshHighlighting();
                DarkHighlightColors darkHighlightColors = new DarkHighlightColors();
                // 关键修复：在初始化期间禁用代码折叠，以避免渲染时的offset越界
                Editor.IsCodeFoldingEnabled = false;
                // 关键修改：先设置一个空的文档，然后再设置实际内容
                // 这样可以避免 InitializeAsync 内部的文本设置触发大量事件
                var documentId = await Editor.InitializeAsync(scriptsHost, darkHighlightColors,
                    workingDirectory, string.Empty, SourceCodeKind.Regular).ConfigureAwait(true);
                // 现在使用批量操作设置实际代码
                Editor.Document.BeginUpdate();
                try
                {
                    Editor.Document.Text = currentCode;
                }
                finally
                {
                    Editor.Document.EndUpdate();
                }
                actions.NameMatchAction.SetTextMatchHighlightRenderer(new TextMatchHighlightRenderer(Editor.TextArea.TextView, darkHighlightColors));
                await actions.Initialize(scriptsHost, documentId);
                m_ViewModel.CurrentScriptPath = scriptManager.SavePath;
                scriptManager.OnSavePathChanged += m_ViewModel.OnSavePathChanged;
                m_ViewModel.ScriptUI.TextFontSize = ExternalSettings.EditorFontSize;
                // 现在编辑器已经完全初始化，可以注册文档相关的事件
                RegisterDocumentEvents();
                // 标记编辑器已完全初始化
                _editorFullyInitialized = true;
                // 触发一次初始的光标位置更新
                UpdateCursorPositionInfo();
                // 强制刷新高亮和语法分析
                Editor.RefreshHighlighting();
                // 延迟启用并刷新折叠，确保文档稳定
                await Task.Delay(100);
                Editor.IsCodeFoldingEnabled = true;
                await SafeRefreshFoldings();
            }
            catch (Exception ex)
            {
                PrintDebug($"InitializeEditor Error: {ex.Message}");
                Debug.WriteLine($"InitializeEditor failed: {ex}");
            }
            finally
            {
                _isInitializing = false;
            }
        }
        private async Task SafeRefreshFoldings()
        {
            if (Editor?.Document == null)
                return;
            try
            {
                // 确保在UI线程上执行
                await this.Dispatcher.InvokeAsync(async () =>
                {
                    try
                    {
                        // 检查文档长度，确保折叠边界有效
                        int documentLength = Editor.Document.TextLength;
                        if (documentLength > 0)
                        {
                            // 调用折叠刷新，但捕获可能的边界异常
                            await Editor.RefreshFoldings();
                        }
                    }
                    catch (ArgumentOutOfRangeException ex)
                    {
                        // 静默处理索引越界错误，避免影响主流程
                        Debug.WriteLine($"Folding out of range exception caught and handled: {ex.Message}");
                    }
                    catch (ArgumentException ex) when (ex.Message.Contains("Folding must be within document boundary"))
                    {
                        // 忽略折叠边界异常，这通常发生在文档尚未完全稳定时
                        Debug.WriteLine("Folding boundary exception caught and handled: " + ex.Message);
                    }
                    catch (Exception ex)
                    {
                        Debug.WriteLine($"RefreshFoldings error: {ex.Message}");
                    }
                }, System.Windows.Threading.DispatcherPriority.Background);
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"SafeRefreshFoldings dispatcher error: {ex.Message}");
            }
        }
        DateTime _EPressedTime = DateTime.MinValue;
        /// <summary>
        /// 快捷键
        /// </summary>
        protected override void OnPreviewKeyDown(KeyEventArgs e)
        {
            base.OnPreviewKeyDown(e);
            if (!e.Handled)
            {
                try
                {
                    if (e.KeyboardDevice.Modifiers == ModifierKeys.Control)
                    {
                        switch (e.Key)
                        {
                            case Key.E:
                                _EPressedTime = DateTime.Now;
                                e.Handled = true;
                                break;
                            case Key.U:
                                if ((DateTime.Now - _EPressedTime).TotalMilliseconds < 800)
                                {
                                    _EPressedTime = DateTime.MinValue;
                                    e.Handled = true;
                                    m_ViewModel.UncommentScriptCommand.Execute(null);
                                }
                                break;
                            case Key.C:
                                if ((DateTime.Now - _EPressedTime).TotalMilliseconds < 800)
                                {
                                    _EPressedTime = DateTime.MinValue;
                                    e.Handled = true;
                                    m_ViewModel.CommmentScriptCommand.Execute(null);
                                }
                                break;
                            case Key.W:
                                if ((DateTime.Now - _EPressedTime).TotalMilliseconds < 800)
                                {
                                    _EPressedTime = DateTime.MinValue;
                                    e.Handled = true;
                                    Editor.WordWrap = !Editor.WordWrap;
                                }
                                break;
                        }
                    }
                }
                catch (Exception ex)
                {
                    PrintDebug($"OnPreviewKeyDown Error (Key: {e.Key}): {ex}");
                    e.Handled = true; // 防止冒泡
                }
            }
        }
        private void OnUnhandledDispatcherException(object? sender, System.Windows.Threading.DispatcherUnhandledExceptionEventArgs args)
        {
            string text = AiMo.Compile.Localization.Local.RunningInChinese ?
                $"异常：{Environment.NewLine} AiMo 代码编辑器遇到了一个未处理的错误，请联系开发者：{Environment.NewLine} user@example.com" :
                $"Error:{Environment.NewLine} AiMo Editor meet an Unhandled Exception, Please Contact Author: {Environment.NewLine} user@example.com";
            text += Environment.NewLine + args.Exception.FormatException();
            // 添加更详细的内部异常信息
            if (args.Exception is TargetInvocationException tie && tie.InnerException != null)
            {
                text += Environment.NewLine + "内部异常: " + tie.InnerException.Message;
                text += Environment.NewLine + "内部堆栈: " + tie.InnerException.StackTrace;
            }
            PrintDebug(text);
            args.Handled = true;
        }
        #region DragDrop
        void OnDragOver(object obj, DragEventArgs e)
        {
            if (e.Data.GetData(DataFormats.FileDrop, false) is string[] files
                && files.Length == 1
                && AiMo.Compile.CodeScripts.IO.CodeIO.IsValidAiMoScriptFilePath(files[0]))
                e.Effects = DragDropEffects.Link;
            else
                e.Effects = DragDropEffects.None;
        }
        void OnDrop(object obj, DragEventArgs e)
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop))
            {
                string[] files = (string[])e.Data.GetData(DataFormats.FileDrop);
                foreach (string file in files)
                {
                    // 在这里添加处理每个文件的代码
                    actions.OpenSaveAction.OpenScriptWithPath(file);
                }
            }
        }
        #endregion
        /// <summary>
        /// 注册基础事件（不依赖文档内容）
        /// </summary>
        void RegisterBasicEvents()
        {
            Application.Current.DispatcherUnhandledException += OnUnhandledDispatcherException;
            Editor.PreviewMouseWheel += m_ViewModel.ScriptUI.MouseWheelChangeSize;
            OutputTextBox.PreviewMouseWheel += m_ViewModel.ScriptUI.MouseWheelChangeSize;
        }
        /// <summary>
        /// 注册文档相关事件（在编辑器完全初始化后调用）
        /// </summary>
        void RegisterDocumentEvents()
        {
            Editor.TextArea.Caret.PositionChanged += CursorPositionChanged;
            Editor.TextArea.SelectionChanged += CursorPositionChanged;
            Editor.TextArea.Document.Changed += m_ViewModel.Document_Changed;
            Editor.TextArea.Document.UpdateFinished += m_ViewModel.Update_Finished;
            Editor.PreviewMouseDoubleClick += actions.NameMatchAction.OnDoubleClickAndMarkText;
            Editor.TextArea.TextEntering += actions.CompletionAction.OnTextEntering;
        }
        /// <summary>
        /// 注销文档相关事件
        /// </summary>
        void UnregisterDocumentEvents()
        {
            Editor.TextArea.Caret.PositionChanged -= CursorPositionChanged;
            Editor.TextArea.SelectionChanged -= CursorPositionChanged;
            Editor.TextArea.Document.Changed -= m_ViewModel.Document_Changed;
            Editor.TextArea.Document.UpdateFinished -= m_ViewModel.Update_Finished;
            Editor.PreviewMouseDoubleClick -= actions.NameMatchAction.OnDoubleClickAndMarkText;
            Editor.TextArea.TextEntering -= actions.CompletionAction.OnTextEntering;
        }
        void UnregisterEvent()
        {
            Application.Current.DispatcherUnhandledException -= OnUnhandledDispatcherException;
            Editor.PreviewMouseWheel -= m_ViewModel.ScriptUI.MouseWheelChangeSize;
            OutputTextBox.PreviewMouseWheel -= m_ViewModel.ScriptUI.MouseWheelChangeSize;
            UnregisterDocumentEvents();
        }
        /// <summary>
        /// 安全地更新光标位置信息
        /// </summary>
        private void UpdateCursorPositionInfo()
        {
            if (!_editorFullyInitialized || Editor?.TextArea?.Caret == null)
                return;
            try
            {
                actions.NameMatchAction.ClearMarkText();
                int count = Editor.SelectionLength;
                m_ViewModel.CursorLocationInfo = $"Ln {Editor.TextArea.Caret.Line}, Col {Editor.TextArea.Caret.Column}" + ((count > 0) ? $", Sel {count}" : "");
            }
            catch (Exception ex)
            {
                PrintDebug($"UpdateCursorPositionInfo Error: {ex.Message}\nStack: {ex.StackTrace}");
            }
        }
        private void CursorPositionChanged(object? sender, EventArgs eventArgs)
        {
            // 只有在编辑器完全初始化后才处理光标位置变化
            if (!_editorFullyInitialized)
                return;
            UpdateCursorPositionInfo();
        }
        #region IAimoWindow
        bool _ClosedActived = false;
        bool IAiMoWindow.CloseActived => _ClosedActived;
        void IAiMoWindow.UpdateState()
        {
            m_ViewModel.ScriptUI.UpdateAllUIWindows();
            m_ViewModel.ScriptUI.UpdateAttention();
        }
        // 两阶段关闭状态机字段
        private bool _closeWorkflowInProgress = false;
        private bool _closeConfirmed = false;
        protected override void OnClosing(CancelEventArgs e)
        {
            SaveFontSize();

            if (_closeConfirmed)
            {
                base.OnClosing(e);
                return;
            }

            // 防止重入
            if (_closeWorkflowInProgress)
            {
                e.Cancel = true;
                return;
            }

            // 第一次进入：取消关闭，异步执行保存检查
            e.Cancel = true;
            _closeWorkflowInProgress = true;

            Dispatcher.InvokeAsync(async () =>
            {
                try
                {
                    var decision = await actions.ClearAction.CheckNotSaveOrCancel();
                    if (decision == CloseDecision.Cancel)
                    {
                        _closeWorkflowInProgress = false;
                        return;
                    }
                    if (decision == CloseDecision.Discard)
                    {
                        // 写保存点
                        scriptManager.WriteSavePoint("close-discard");
                    }
                    _closeConfirmed = true;
                    Close(); // 第二次进入 OnClosing，此时 _closeConfirmed=true 直接放行
                }
                catch
                {
                    _closeWorkflowInProgress = false;
                }
            });
        }
        void SaveFontSize()
        {
            ExternalSettings.EditorFontSize = m_ViewModel.ScriptUI.TextFontSize;
            Task.Run(ExternalSettings.Save);
        }
        protected override void OnClosed(EventArgs e)
        {
            base.OnClosed(e);
            _ClosedActived = true;
            UnregisterEvent();
            // 放掉产物凭据。窗口没了,那份 DLL 就没人在用了 ——
            // 不放的话回收器会一直认为它在被装载,于是每开一次编辑器就在磁盘上留一组永不回收的产物。
            scriptManager.Dispose();
        }
        void IDebugPrinter.PrintDebug(string text)
        {
            PrintDebug(text);
        }
        public void ClearPrintText()
        {
            _ = OutputTextBox.Dispatcher.InvokeAsync(() =>
            {
                try
                {
                    OutputTextBox.Clear();
                }
                catch (Exception ex)
                {
                    Debug.WriteLine($"ClearPrintText error: {ex.Message}");
                }
            });
        }
        public void PrintDebug(string message)
        {
            if (!_ClosedActived && !string.IsNullOrEmpty(message))
            {
                _ = OutputTextBox.Dispatcher.InvokeAsync(() =>
                {
                    try
                    {
                        OutputTextBox.AppendText($"[{DateTime.Now:HH:mm:ss}] " + message + Environment.NewLine);
                        // 使用 TextBox 原生 API 高效截断，避免大量临时字符串对象
                        if (OutputTextBox.LineCount > 300)
                        {
                            int overCount = OutputTextBox.LineCount - 300;
                            int index = OutputTextBox.GetCharacterIndexFromLineIndex(overCount);
                            if (index > 0)
                            {
                                OutputTextBox.Text = OutputTextBox.Text.Substring(index);
                                OutputTextBox.CaretIndex = OutputTextBox.Text.Length;
                                OutputTextBox.ScrollToEnd();
                            }
                        }
                        OutputTextBox.ScrollToEnd();
                    }
                    catch (Exception ex)
                    {
                        // 捕获可能的异常，避免影响主流程
                        Debug.WriteLine($"PrintDebug error: {ex.Message}");
                    }
                }, System.Windows.Threading.DispatcherPriority.Background);
            }
        }
        #endregion
    }
}
