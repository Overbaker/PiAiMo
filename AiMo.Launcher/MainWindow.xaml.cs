// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Threading;
using System.Linq;
using System.Runtime.Versioning;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Media;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    /// <summary>The local session entry owns its Router; host processes remain independent.</summary>
    [SupportedOSPlatform("windows")]
    public partial class MainWindow : Window
    {
        const int MaxLogLines = 200;
        static readonly TimeSpan ShutdownBudget = TimeSpan.FromSeconds(130);
        readonly List<string> log = new();
        readonly LauncherLog persistentLog;
        readonly string settingsPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AiMo", "launcher-settings.json");
        readonly string routerExe;
        readonly string pipeName;
        RouterSupervisor? supervisor;
        ConnectorSupervisor? connector;
        System.Windows.Forms.NotifyIcon? tray;
        bool cloudChanging;
        bool manualPairChanging;
        bool firstLoginAttempted;
        bool packagePrepared;
        bool changing;
        bool exitConfirmed;
        bool exitQueued;
        Func<string>? notice;
        Func<string> updateText = () => LauncherText.UpdateHint;
        Func<string> manualPairText = () => "";
        Func<string> diagnosticsText = () => "";
        bool collectingDiagnostics;
        AvailableUpdate? availableUpdate;
        CancellationTokenSource? updateCheckCancellation;
        readonly CancellationTokenSource updateLifetime = new();
        bool checkingUpdate;

        public MainWindow()
        {
            persistentLog = LauncherLog.OpenDefault();
            LauncherText.Language = InterfaceLanguageResolver.Resolve(LauncherSettings.Load(settingsPath), CultureInfo.CurrentUICulture.Name);
            InitializeComponent();
            ApplyText();
            pipeName = ControlPipeNames.RouterForCurrentUser();
            routerExe = Environment.GetEnvironmentVariable("AIMO_ROUTER_EXE")
                ?? Path.Combine(AppContext.BaseDirectory, "lib", "AiMo.Router.exe");
            Loaded += async (_, _) =>
            {
                tray = new System.Windows.Forms.NotifyIcon { Icon = System.Drawing.SystemIcons.Application, Text = LauncherText.ProductName, Visible = true };
                var menu = new System.Windows.Forms.ContextMenuStrip();
                menu.Items.Add(LauncherText.OpenAiMo, null, (_, _) => RestoreWindow());
                menu.Items.Add(LauncherText.OpenWorkbench, null, (_, _) => OpenWorkbench());
                menu.Items.Add(LauncherText.Quit, null, async (_, _) => await QuitAsync());
                tray.ContextMenuStrip = menu;
                tray.DoubleClick += (_, _) => RestoreWindow();
                await Launch();
                if (!exitConfirmed) StartConnector();
                if (!exitConfirmed) _ = CheckUpdatesAsync();
                _ = Task.Run(UpdateCheck.RemoveLegacyDownloads);
            };
            Closing += (_, e) =>
            {
                if (exitConfirmed) return;
                e.Cancel = true;
                Hide();
            };
            Closed += (_, _) => { updateLifetime.Cancel(); connector?.Dispose(); supervisor?.Dispose(); tray?.Dispose(); };
        }

        void ApplyText()
        {
            Title = LauncherText.WindowTitle;
            BrandTitle.Text = LauncherText.ProductName;
            BrandSubtitle.Text = LauncherText.BrandSubtitle;
            ConnectionHint.Text = LauncherText.ConnectComputer;
            ConnectionHint.ToolTip = LauncherText.SendBindingHint;
            LocalServiceLabel.Text = LauncherText.LocalService;
            StatusText.Text = LauncherText.CheckingService;
            CloudWorkbenchLabel.Text = LauncherText.CloudWorkbench;
            CloudStatusText.Text = LauncherText.CheckingConnection;
            ManualPairTitle.Text = LauncherText.ManualPairTitle;
            ManualPairHint.Text = LauncherText.ManualPairHint;
            PairingIdLabel.Text = LauncherText.PairingId;
            PairingCodeLabel.Text = LauncherText.PairingCode;
            PairButton.Content = LauncherText.PairAndConnect;
            WorkbenchButton.Content = LauncherText.OpenWorkbench;
            CloudActionButton.Content = LauncherText.LoginAndConnect;
            DiagnosticsExpander.Header = LauncherText.Diagnostics;
            CollectDiagnosticsButton.Content = LauncherText.CollectDiagnostics;
            CollectDiagnosticsButton.IsEnabled = !collectingDiagnostics;
            RestartButton.Content = LauncherText.Retry;
            QuitButton.Content = LauncherText.Quit;
            ShortcutButton.Content = LauncherText.AddDesktopShortcut;
            CloseToTrayHint.Text = LauncherText.CloseToTray;
            LanguageButton.Content = LauncherText.LanguageToggle;
            LanguageButton.ToolTip = LauncherText.LanguageToggleHint;
            UpdateButton.Content = checkingUpdate ? LauncherText.CancelUpdateCheck
                : availableUpdate == null ? LauncherText.CheckUpdates : LauncherText.DownloadUpdate;
            UpdateStatus.Text = updateText();
            ManualPairStatus.Text = manualPairText();
            DiagnosticsStatus.Text = diagnosticsText();
            if (tray?.ContextMenuStrip is { } menu)
            {
                tray.Text = LauncherText.ProductName;
                menu.Items[0].Text = LauncherText.OpenAiMo;
                menu.Items[1].Text = LauncherText.OpenWorkbench;
                menu.Items[2].Text = LauncherText.Quit;
            }
        }

        void OnLanguage(object sender, RoutedEventArgs e)
        {
            LauncherText.Language = LauncherText.Language == InterfaceLanguage.Chinese
                ? InterfaceLanguage.English : InterfaceLanguage.Chinese;
            LauncherSettings.Save(settingsPath, LauncherText.Language);
            ApplyText();
            Refresh(false);
        }

        void SetUpdateStatus(Func<string> text)
        {
            updateText = text;
            UpdateStatus.Text = text();
        }

        void SetManualPairStatus(Func<string> text)
        {
            manualPairText = text;
            ManualPairStatus.Text = text();
        }

        void SetDiagnosticsStatus(Func<string> text)
        {
            diagnosticsText = text;
            DiagnosticsStatus.Text = text();
            DiagnosticsStatus.Visibility = Visibility.Visible;
        }

        async void OnCollectDiagnostics(object sender, RoutedEventArgs e)
        {
            if (collectingDiagnostics) return;
            collectingDiagnostics = true;
            CollectDiagnosticsButton.IsEnabled = false;
            SetDiagnosticsStatus(() => LauncherText.CollectingDiagnostics);
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(updateLifetime.Token);
            budget.CancelAfter(TimeSpan.FromMinutes(2));
            try
            {
                var collector = new DiagnosticsCollector(connector, supervisor, persistentLog);
                string path = await collector.CollectAsync(budget.Token);
                SetDiagnosticsStatus(() => LauncherText.DiagnosticsSaved(path));
                var info = new ProcessStartInfo("explorer.exe") { UseShellExecute = false };
                info.ArgumentList.Add("/select," + path);
                Process.Start(info);
            }
            catch (Exception error)
            {
                SetDiagnosticsStatus(() => LauncherText.DiagnosticsFailed(error.Message));
            }
            finally
            {
                collectingDiagnostics = false;
                CollectDiagnosticsButton.IsEnabled = true;
            }
        }

        void OnShortcuts(object sender, RoutedEventArgs e)
        {
            try
            {
                var lines = LauncherShortcuts.Ensure(Path.Combine(AppContext.BaseDirectory, "AiMo.Launcher.exe"));
                foreach (var line in lines) Append(LauncherText.ShortcutLog(line));
                System.Windows.MessageBox.Show(string.Join(Environment.NewLine, lines), LauncherText.ShortcutsTitle, MessageBoxButton.OK, MessageBoxImage.Information);
            }
            catch (InvalidOperationException error) { System.Windows.MessageBox.Show(error.Message, LauncherText.ShortcutsTitle, MessageBoxButton.OK, MessageBoxImage.Warning); }
        }

        async Task Launch()
        {
            if (changing) return;
            changing = true;
            notice = null;
            Refresh();
            try
            {
                if (!packagePrepared)
                {
                    int unblocked = PackageUnblocker.Unblock(AppContext.BaseDirectory);
                    packagePrepared = true;
                    if (unblocked > 0) Append(LauncherText.UnblockedFiles(unblocked));
                }
                bool reconnect = connector?.IsRunning == true && connector.Snapshot.Phase is
                    ConnectorLauncherPhase.Online or ConnectorLauncherPhase.Connecting or ConnectorLauncherPhase.Offline;
                if (connector?.Snapshot.Phase == ConnectorLauncherPhase.External)
                {
                    notice = () => LauncherText.ConnectorExternalRestart;
                    return;
                }
                if (reconnect && !await connector!.CommandAsync("disconnect", ShutdownBudget))
                { notice = () => LauncherText.ConnectorBusyRestart; return; }
                if (supervisor != null && !await supervisor.StopAsync(ShutdownBudget))
                {
                    notice = () => LauncherText.OldServiceStillRunning;
                    return;
                }
                supervisor?.Dispose();
                supervisor = null;
                if (exitQueued)
                {
                    exitQueued = false;
                    exitConfirmed = true;
                    Close();
                    return;
                }
                log.Clear();
                supervisor = RouterSupervisor.Start(routerExe, pipeName, AppendRouter, Refresh);
                if (reconnect) await connector!.CommandAsync("connect", ShutdownBudget);
            }
            catch (Exception error)
            {
                notice = () => LauncherText.ServiceStartFailedHint;
                Append(error.Message);
            }
            finally
            {
                changing = false;
                if (!exitConfirmed) Refresh();
                if (exitQueued && !exitConfirmed)
                {
                    exitQueued = false;
                    await QuitAsync();
                }
            }
        }

        async Task QuitAsync()
        {
            if (exitConfirmed) return;
            if (changing) { exitQueued = true; return; }
            if (connector?.Snapshot.ActiveExecutions > 0 && System.Windows.MessageBox.Show(
                LauncherText.ConfirmQuitActive, LauncherText.QuitTitle,
                MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            if (connector?.Snapshot.Phase == ConnectorLauncherPhase.External && supervisor?.Snapshot.Phase == RouterSupervisorPhase.Ready
                && System.Windows.MessageBox.Show(LauncherText.ConfirmQuitExternal, LauncherText.QuitTitle,
                    MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            changing = true;
            notice = null;
            Refresh();
            try
            {
                if (connector != null && !await connector.StopAsync(ShutdownBudget))
                { notice = () => LauncherText.ConnectorQuitUnconfirmed; return; }
                if (supervisor != null && !await supervisor.StopAsync(ShutdownBudget))
                {
                    notice = () => LauncherText.ServiceQuitUnconfirmed;
                    return;
                }
                exitConfirmed = true;
                Close();
            }
            catch (Exception error)
            {
                notice = () => LauncherText.QuitUnconfirmed;
                Append(error.Message);
            }
            finally
            {
                changing = false;
                if (!exitConfirmed) Refresh();
            }
        }

        void Refresh() => Refresh(true);

        void Refresh(bool allowFirstLogin) => Dispatch(() =>
        {
            RouterSupervisorSnapshot state = supervisor?.Snapshot
                ?? new RouterSupervisorSnapshot(RouterSupervisorPhase.Starting, null, 0, null);
            bool retry = false;
            RestartButton.Content = LauncherText.Retry;
            QuitButton.Content = LauncherText.Quit;
            switch (state.Phase)
            {
                case RouterSupervisorPhase.Ready:
                    Paint("Md.Success", LauncherText.ServiceReady);
                    Show(HintText, LauncherText.ServiceOwnedHint);
                    break;
                case RouterSupervisorPhase.External:
                    Paint("Md.Warning", LauncherText.RouterExternal);
                    Show(HintText, LauncherText.RouterExternalHint);
                    RestartButton.Content = LauncherText.CheckAgain;
                    retry = true;
                    break;
                case RouterSupervisorPhase.Stopping:
                    Paint("Md.Outline", LauncherText.FinishingWork);
                    Show(HintText, LauncherText.NoNewRouterOnQuit);
                    break;
                case RouterSupervisorPhase.Stopped:
                    Paint("Md.Outline", LauncherText.ServiceStopped);
                    Show(HintText, LauncherText.ServiceStoppedHint);
                    RestartButton.Content = LauncherText.Start;
                    retry = true;
                    break;
                case RouterSupervisorPhase.Failed:
                    Paint("Md.Error", LauncherText.ServiceStartFailed(Explain(state.FailureCode)));
                    Show(HintText, Advise(state.FailureCode));
                    retry = true;
                    break;
                case RouterSupervisorPhase.Starting:
                    Paint("Md.Outline", LauncherText.ServiceStarting);
                    Hide(HintText);
                    break;
                default:
                    Paint("Md.Error", LauncherText.ServiceUnknown);
                    Show(HintText, LauncherText.CheckVersionsHint);
                    break;
            }
            if (notice != null) Show(HintText, notice());
            RestartButton.Visibility = retry ? Visibility.Visible : Visibility.Collapsed;
            RestartButton.IsEnabled = !changing;
            QuitButton.IsEnabled = !changing;
            RefreshCloud(allowFirstLogin);
        });

        static string Explain(string? failure) => failure switch
        {
            "exe_missing" => LauncherText.PackageIncomplete,
            "startup_timeout" => LauncherText.ReadyNotConfirmed,
            "startup_identity_mismatch" or "startup_protocol_invalid" => LauncherText.ComponentMismatch,
            "listener_failed" => LauncherText.ListenerFailed,
            "process_exited" => LauncherText.ProcessExited,
            _ => LauncherText.ServiceUnavailable,
        };

        static string Advise(string? failure) => failure switch
        {
            "exe_missing" => LauncherText.CheckPackageHint,
            "startup_identity_mismatch" or "startup_protocol_invalid" or "startup_record_missing"
                => LauncherText.MatchingPackageHint,
            "startup_timeout" => LauncherText.StartupTimeoutHint,
            _ => LauncherText.RetryDiagnosticsHint,
        };

        /// <summary>lampToken is a Theme.xaml brush key (Md.Success / Md.Warning / Md.Error / Md.Outline).</summary>
        void Paint(string lampToken, string status)
        {
            Lamp.SetResourceReference(System.Windows.Shapes.Shape.FillProperty, lampToken);
            StatusText.Text = status;
        }

        static void Hide(UIElement element) => element.Visibility = Visibility.Collapsed;

        void Show(System.Windows.Controls.TextBlock hint, string text)
        {
            hint.Text = text;
            hint.Visibility = Visibility.Visible;
        }

        static void Show(UIElement element) => element.Visibility = Visibility.Visible;

        void Append(string line) => AppendLine("launcher", line);
        void AppendRouter(string line) => AppendLine("router", line);

        void AppendLine(string source, string line) => Dispatch(() =>
        {
            persistentLog.Write(source, line);
            log.Add(line);
            if (log.Count > MaxLogLines) log.RemoveRange(0, log.Count - MaxLogLines);
            LogText.Text = string.Join(Environment.NewLine, log);
            LogText.ScrollToEnd();
        });

        void Dispatch(Action action)
        {
            if (Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished) return;
            if (Dispatcher.CheckAccess()) action();
            else Dispatcher.BeginInvoke(action);
        }

        async void OnRestart(object sender, RoutedEventArgs e) => await Launch();
        async void OnQuit(object sender, RoutedEventArgs e) => await QuitAsync();

        void RestoreWindow() { Show(); WindowState = WindowState.Normal; Activate(); }
        void OpenWorkbench()
        {
            try { Process.Start(new ProcessStartInfo(connector?.Snapshot.CloudUrl ?? AiMo.Common.ProductConfig.CloudUrl) { UseShellExecute = true }); }
            catch (Exception) { Append(LauncherText.BrowserOpenFailed); }
        }
        void OnWorkbench(object sender, RoutedEventArgs e) => OpenWorkbench();

        void StartConnector()
        {
            if (connector?.IsRunning == true) return;
            connector?.Dispose();
            firstLoginAttempted = false;
            connector = new ConnectorSupervisor(RefreshCloud, line => Append(LauncherText.ConnectorLog(line)));
            connector.Start(AppContext.BaseDirectory);
            RefreshCloud();
        }

        void RefreshCloud() => RefreshCloud(true);

        void RefreshCloud(bool allowFirstLogin) => Dispatch(() =>
        {
            var state = connector?.Snapshot ?? new ConnectorLauncherState(ConnectorLauncherPhase.Starting, null,
                AiMo.Common.ProductConfig.CloudUrl, null, 0, null);
            CloudStatusText.Text = state.ErrorCode == "device_revoked" ? LauncherText.AuthorizationRevoked : state.Phase switch
            {
                ConnectorLauncherPhase.Starting => LauncherText.ConnectorStarting,
                ConnectorLauncherPhase.Unpaired when state.ErrorCode is "device_revoked" or "device_unauthorized" => LauncherText.DeviceAuthorizationExpired,
                ConnectorLauncherPhase.Unpaired when state.ErrorCode is "owner_unavailable" or "system_directory_unavailable" => LauncherText.WindowsUserUnknown,
                ConnectorLauncherPhase.Unpaired when state.ErrorCode == "storage_acl_failed" => LauncherText.DeviceDataUnprotected,
                ConnectorLauncherPhase.Unpaired when state.ErrorCode != null => LauncherText.LoginIncomplete,
                ConnectorLauncherPhase.Unpaired => LauncherText.AccountUnpaired,
                ConnectorLauncherPhase.Paired => LauncherText.PairedDisconnected,
                ConnectorLauncherPhase.Authorizing => LauncherText.AwaitingAuthorization,
                ConnectorLauncherPhase.Connecting => LauncherText.CloudConnecting,
                ConnectorLauncherPhase.Online => LauncherText.CloudConnected,
                ConnectorLauncherPhase.Offline => LauncherText.CloudReconnecting,
                ConnectorLauncherPhase.Draining => LauncherText.ExecutionsDraining,
                ConnectorLauncherPhase.External => LauncherText.ConnectionExternal,
                ConnectorLauncherPhase.Stopped => LauncherText.ConnectorStopped,
                _ => state.ErrorCode switch
                {
                    "device_revoked" or "device_unauthorized" => LauncherText.DeviceAuthorizationUnavailable,
                    "owner_unavailable" or "system_directory_unavailable" => LauncherText.WindowsUserUnknown,
                    "storage_acl_failed" => LauncherText.DeviceDataUnprotected,
                    _ => LauncherText.ConnectorUnavailable,
                },
            };
            BindingText.Text = state.ErrorCode == "device_revoked" ? LauncherText.RevokedBindingHint
                : state.Paired == true ? LauncherText.PairedBindingHint
                : state.ErrorCode != null ? state.ErrorCode switch
                {
                    "device_revoked" or "device_unauthorized" => LauncherText.ReauthorizeBindingHint,
                    "owner_unavailable" or "system_directory_unavailable" => LauncherText.WindowsUserHint,
                    "storage_acl_failed" => LauncherText.DeviceDataHint,
                    _ => LauncherText.LoginRetryHint,
                }
                : state.Paired == false ? LauncherText.FirstLoginHint
                : LauncherText.WorkbenchAccountHint;
            ActivityText.Text = state.ActiveExecutions > 0 ? LauncherText.ActiveExecutions(state.ActiveExecutions) : "";
            CloudActionButton.Content = state.Phase switch
            {
                ConnectorLauncherPhase.Unpaired => LauncherText.LoginAndConnect,
                ConnectorLauncherPhase.Authorizing => LauncherText.CancelLogin,
                ConnectorLauncherPhase.Connecting or ConnectorLauncherPhase.Online or ConnectorLauncherPhase.Offline => LauncherText.Disconnect,
                ConnectorLauncherPhase.External => LauncherText.CheckAgain,
                _ => LauncherText.ConnectOrRetry,
            };
            CloudActionButton.IsEnabled = !changing && (!cloudChanging || state.Phase == ConnectorLauncherPhase.Authorizing)
                && state.Phase is not (ConnectorLauncherPhase.Starting or ConnectorLauncherPhase.Draining);
            ManualPairPanel.Visibility = state.Paired == false && state.Phase is not (ConnectorLauncherPhase.Starting or ConnectorLauncherPhase.External)
                ? Visibility.Visible : Visibility.Collapsed;
            PairButton.IsEnabled = !changing && !manualPairChanging
                && state.Phase is (ConnectorLauncherPhase.Unpaired or ConnectorLauncherPhase.Authorizing);
            if (allowFirstLogin && ConnectorFirstRunPolicy.ShouldBegin(state.Phase, firstLoginAttempted, changing, cloudChanging))
            {
                firstLoginAttempted = true;
                _ = Dispatcher.BeginInvoke(new Action(() => _ = RunCloudActionAsync("login")));
            }
        });

        async Task RunCloudActionAsync(string action)
        {
            if (connector == null || !connector.IsRunning) { StartConnector(); return; }
            cloudChanging = true; RefreshCloud();
            try { await connector.CommandAsync(action, action == "login" ? TimeSpan.FromMinutes(10) : ShutdownBudget); }
            finally { cloudChanging = false; RefreshCloud(); }
        }

        async void OnCloudAction(object sender, RoutedEventArgs e)
        {
            if (connector == null || !connector.IsRunning) { StartConnector(); return; }
            string action = connector.Snapshot.Phase switch
            {
                ConnectorLauncherPhase.Unpaired => "login",
                ConnectorLauncherPhase.Authorizing or ConnectorLauncherPhase.Connecting or ConnectorLauncherPhase.Online or ConnectorLauncherPhase.Offline => "disconnect",
                _ => "connect",
            };
            await RunCloudActionAsync(action);
        }

        async Task CheckUpdatesAsync()
        {
            if (checkingUpdate) return;
            checkingUpdate = true; availableUpdate = null;
            using var request = CancellationTokenSource.CreateLinkedTokenSource(updateLifetime.Token);
            updateCheckCancellation = request;
            UpdateButton.IsEnabled = true; UpdateButton.Content = LauncherText.CancelUpdateCheck;
            try
            {
                string marker = Path.Combine(AppContext.BaseDirectory, "installed-release.txt");
                string? installed = File.Exists(marker) ? File.ReadAllText(marker).Trim() : null;
                SetUpdateStatus(() => LauncherText.CheckingUpdates);
                availableUpdate = await UpdateCheck.Check(installed,
                    new Progress<string>(_ => { if (ReferenceEquals(updateCheckCancellation, request) && !request.IsCancellationRequested) SetUpdateStatus(() => LauncherText.CheckingUpdates); }), request.Token);
                SetUpdateStatus(() => availableUpdate == null ? LauncherText.NoUpdates : LauncherText.NewUpdate(availableUpdate.Tag));
            }
            catch (OperationCanceledException) { SetUpdateStatus(() => LauncherText.UpdateCheckCanceled); }
            catch (UpdateConfigurationException error) { SetUpdateStatus(error.Text); }
            catch (InvalidDataException) { SetUpdateStatus(() => LauncherText.InvalidUpdateData); }
            catch (Exception) { SetUpdateStatus(() => LauncherText.UpdateCheckFailed); }
            finally { updateCheckCancellation = null; checkingUpdate = false; UpdateButton.IsEnabled = true; UpdateButton.Content = availableUpdate == null ? LauncherText.CheckUpdates : LauncherText.DownloadUpdate; }
        }

        async void OnUpdate(object sender, RoutedEventArgs e)
        {
            if (checkingUpdate) { updateCheckCancellation?.Cancel(); return; }
            AvailableUpdate? update = availableUpdate;
            if (update == null) { await CheckUpdatesAsync(); return; }
            SetUpdateStatus(() => LauncherText.UpdateVerified(update.Tag));
            try { Process.Start(new ProcessStartInfo(update.ReleasePage) { UseShellExecute = true }); }
            catch (Exception) { SetUpdateStatus(() => LauncherText.UpdateBrowserFailed(update.Tag)); }
        }

        async void OnManualPair(object sender, RoutedEventArgs e)
        {
            string pairingId = PairingIdText.Text.Trim();
            string pairingCode = PairingCodeText.Password.Trim();
            if (!Guid.TryParseExact(pairingId, "D", out Guid parsedId) || parsedId == Guid.Empty
                || pairingCode.Length != 43 || pairingCode.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '_' or '-')))
            {
                SetManualPairStatus(() => LauncherText.PairingInputInvalid);
                return;
            }
            if (connector == null || !connector.IsRunning)
            {
                SetManualPairStatus(() => LauncherText.ConnectorNotStarted);
                return;
            }
            PairingCodeText.Password = "";
            manualPairChanging = true; SetManualPairStatus(() => LauncherText.Pairing); RefreshCloud();
            try
            {
                if (connector.Snapshot.Phase == ConnectorLauncherPhase.Authorizing
                    && !await connector.CommandAsync("disconnect", ShutdownBudget))
                { SetManualPairStatus(() => LauncherText.BrowserAuthorizationPending); return; }
                bool paired = await connector.PairAsync(parsedId.ToString("D"), pairingCode, TimeSpan.FromSeconds(45));
                SetManualPairStatus(() => paired ? LauncherText.PairingSucceeded : LauncherText.PairingFailed);
                if (paired) PairingIdText.Text = "";
            }
            finally
            {
                pairingCode = "";
                manualPairChanging = false; RefreshCloud();
            }
        }
    }
}
