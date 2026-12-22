// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Globalization;
using System.Linq;
using System.Windows;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    public partial class App : System.Windows.Application
    {
        /// <summary>
        /// Handles Setup's finish-page request (shortcuts, and whether to open the window) before the Router or the
        /// tray starts. While a fresh request exists, a Launcher that is elevated, or that is confirmed not to belong to
        /// the desktop user, starts nothing: Setup's hand-off reached the wrong account, and a Router started there would
        /// own the pipe for that account. It says so and leaves the request for the right user. An unknown desktop owner
        /// (no shell to read) is not a mismatch.
        /// </summary>
        protected override void OnStartup(StartupEventArgs e)
        {
            base.OnStartup(e);
            string settings = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AiMo", "launcher-settings.json");
            LauncherText.Language = InterfaceLanguageResolver.Resolve(LauncherSettings.Load(settings), CultureInfo.CurrentUICulture.Name);
            string launcher = Path.Combine(AppContext.BaseDirectory, "AiMo.Launcher.exe");
            bool shortcutsOnly = e.Args.Contains("--create-shortcuts", StringComparer.OrdinalIgnoreCase);
            bool elevated = LauncherShortcuts.IsElevated();
            if (SetupRequest.Fresh() && (elevated || LauncherShortcuts.IsDesktopUser() == false))
            {
                System.Windows.MessageBox.Show(elevated
                    ? LauncherText.InstalledElevated
                    : LauncherText.InstalledWrongUser,
                    LauncherText.ProductName, MessageBoxButton.OK, MessageBoxImage.Information);
                Shutdown(0); return;
            }
            var request = elevated ? null : SetupRequest.TakePending();
            // An elevated HKCU is the administrator's hive, not this user's.
            var redirected = elevated ? Array.Empty<string>() : RhinoPluginRegistration.Repair(AppContext.BaseDirectory);
            if (redirected.Count > 0)
                System.Windows.MessageBox.Show(LauncherText.PluginRedirected + Environment.NewLine + string.Join(Environment.NewLine, redirected)
                    + Environment.NewLine + Environment.NewLine + LauncherText.RestartRhinoHint,
                    LauncherText.PluginTitle, MessageBoxButton.OK, MessageBoxImage.Information);
            if (request?.CreateShortcuts == true || shortcutsOnly)
            {
                try
                {
                    var results = LauncherShortcuts.Ensure(launcher);
                    if (LauncherShortcuts.Failed(results))
                        System.Windows.MessageBox.Show(string.Join(Environment.NewLine, results) + Environment.NewLine + Environment.NewLine + LauncherText.ShortcutsRetryHint,
                            LauncherText.ShortcutsTitle, MessageBoxButton.OK, MessageBoxImage.Warning);
                }
                catch (InvalidOperationException) { /* elevated: nothing to do */ }
            }
            if ((request != null && !request.Launch) || shortcutsOnly) { Shutdown(0); return; }
            var window = new MainWindow();
            MainWindow = window;
            ShutdownMode = ShutdownMode.OnMainWindowClose;
            window.Show();
        }
    }
}
