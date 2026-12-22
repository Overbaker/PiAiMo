// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;
using AiMo.Common.Capture;
using AiMo.Rhino.Operations;
using Rhino;
using Rhino.Commands;
using Rhino.Input;
using Rhino.Input.Custom;
using Rhino.ApplicationSettings;

namespace AiMo.Rhino.Main
{
    [CommandStyle(Style.NotUndoable)]
    public sealed class AiMoSendCommand : Command
    {
        const string Setting = "AiMo.SendOnCapture";
        static bool Chinese => (AppearanceSettings.LanguageIdentifier & 0x3ff) == 0x04;
        static string Text(string key) => HostCaptureText.Get(key, Chinese);
        public override string EnglishName => "AiMoSend";
        public override string LocalName => Text("name");
        public AiMoSendCommand()
        {
            Command.EndCommand += OnEndCommand;
            if (!CommandAliasList.IsAlias("AiMoSend")) CommandAliasList.Add("AiMoSend", "! _AiMoSend");
            // Installed beside the existing product entry, outside the framework-specific plugin folders.
            string root = Path.GetDirectoryName(Path.GetDirectoryName(typeof(AiMoSendCommand).Assembly.Location));
            string toolbar = Path.Combine(root, "AiMo.rui");
            if (File.Exists(toolbar))
            {
                try { RhinoApp.ToolbarFiles.Open(toolbar); } catch { /* Command remains available. */ }
            }
        }
        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            var image = new OptionToggle(true, "No", "Yes");
            var labels = new OptionToggle(false, "No", "Yes");
            var selection = new OptionToggle(true, "No", "Yes");
            var onCapture = new OptionToggle(doc.Strings.GetValue(Setting) == "Yes", "No", "Yes");
            CaptureHotkeyChoice hotkey = null;
            bool changedPreference = false;
            // The everyday command/toolbar sends immediately. The dashed command exposes options for macros.
            if (mode == RunMode.Scripted)
            {
                RhinoApp.WriteLine(CaptureHotkey.Status);
                using (var options = new GetOption())
                {
                    options.SetCommandPrompt(Text("options")); options.AcceptNothing(true);
                    options.AddOptionToggle("Image", ref image); options.AddOptionToggle("Labels", ref labels);
                    options.AddOptionToggle("Selection", ref selection);
                    int toggle = options.AddOptionToggle("OnCapture", ref onCapture);
                    int hotkeyOption = options.AddOption("Hotkey", CaptureHotkey.Enabled ? "On" : "Off");
                    for (;;)
                    {
                        var result = options.Get();
                        if (result == GetResult.Nothing) break;
                        if (result != GetResult.Option) return Result.Cancel;
                        if (options.OptionIndex() == toggle) changedPreference = true;
                        if (options.OptionIndex() == hotkeyOption)
                        {
                            // StringOptionValue consumes Hotkey=<combo> in Rhino 7/8 scripts.
                            string input = options.Option().StringOptionValue;
                            if (string.IsNullOrEmpty(input))
                            {
                                using (var value = new GetString())
                                {
                                    value.SetCommandPrompt(Text("hotkey_prompt"));
                                    value.SetDefaultString(CaptureHotkey.Enabled ? CaptureHotkey.PreferredCombination : "Off");
                                    value.AcceptNothing(true);
                                    var answer = value.Get();
                                    if (answer != GetResult.String && answer != GetResult.Nothing) return Result.Cancel;
                                    input = value.StringResult();
                                }
                            }
                            if (!CaptureHotkeyChoice.TryParse(input, out hotkey, out var error))
                            {
                                RhinoApp.WriteLine(Text(error));
                                return Result.Failure;
                            }
                        }
                    }
                }
            }
            if (hotkey != null)
            {
                CaptureHotkey.Configure(hotkey);
                if (!changedPreference) return Result.Success;
            }
            if (changedPreference)
            {
                // The sole explicit document-setting exception. No undo record or object attributes are touched.
                doc.Strings.SetString(Setting, onCapture.CurrentValue ? "Yes" : "No");
                RhinoApp.WriteLine(Text("onCapture"));
                return Result.Success;
            }
            return Send(doc, image.CurrentValue, labels.CurrentValue, selection.CurrentValue, "command");
        }
        internal static Result Send(RhinoDoc doc, bool image, bool labels, bool selection, string trigger, Bitmap clipboard = null)
        {
            CaptureDiagnostics.Write(CaptureLogEvent.CaptureStart, trigger);
            try
            {
                var frame = HostCaptureBuilder.Build(doc, true, labels, selection, trigger, clipboard);
                CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult);
                bool copied = CopyToClipboard(frame, out string clipboardMessage);
                // Feedback for the foreground browser must not wait for the Connector/pipe timeout.
                if (trigger == "hotkey") CaptureHotkey.Feedback(clipboardMessage, !copied);
                if (!image) frame.ImagePngBase64 = null;
                bool chinese = Chinese;
                _ = Task.Run(async () => {
                    string message;
                    bool delivered = false;
                    try
                    {
                        var result = await CaptureTransport.SendAsync(frame, allowSpool: trigger != "clipboard_hook").ConfigureAwait(false);
                        delivered = result.Ok;
                        CaptureDiagnostics.Write(CaptureLogEvent.PushResult, result.Ok ? result.State ?? "queued" : result.Code ?? "unexpected");
                        message = HostCaptureText.Format(result.Ok ? result.State ?? "queued" : result.Code ?? "unexpected", chinese, result.Detail);
                    }
                    catch (Exception error)
                    {
                        CaptureDiagnostics.Write(CaptureLogEvent.PushResult, CaptureDiagnostics.ResultCode(error.GetBaseException().Message.Split(':')[0]));
                        message = HostCaptureText.FromException(error, chinese);
                    }
                    RhinoApp.InvokeOnUiThread((Action)(() => {
                        string resultMessage = (copied ? HostCaptureText.Get("copied", chinese) + " " : "") + message;
                        if (trigger == "hotkey" && !delivered) CaptureHotkey.Feedback(resultMessage, true);
                        else RhinoApp.WriteLine(resultMessage);
                    }));
                });
                return Result.Success;
            }
            catch (Exception error)
            {
                CaptureDiagnostics.Write(CaptureLogEvent.CaptureResult, CaptureDiagnostics.ResultCode(error.GetBaseException().Message.Split(':')[0]));
                string message = HostCaptureText.FromException(error, Chinese);
                if (trigger == "hotkey") CaptureHotkey.Feedback(message, true);
                else RhinoApp.WriteLine(message);
                return Result.Failure;
            }
        }
        static bool CopyToClipboard(CaptureFrame frame, out string message)
        {
            message = Text("copied");
            try
            {
                if (string.IsNullOrEmpty(frame.ImagePngBase64)) throw new InvalidOperationException("capture PNG is missing");
                byte[] bytes = Convert.FromBase64String(frame.ImagePngBase64);
                using (var png = new MemoryStream(bytes))
                using (var decoded = System.Drawing.Image.FromStream(png))
                using (var bitmap = new Bitmap(decoded))
                {
                    var data = new DataObject();
                    data.SetData(DataFormats.Bitmap, true, bitmap);
                    png.Position = 0;
                    data.SetData("PNG", false, png);
                    string html = CaptureClipboard.Html(frame.Record, frame.ImagePngBase64);
                    if (html != null) data.SetData(DataFormats.Html, false, html);
                    Clipboard.SetDataObject(data, true);
                    CaptureDiagnostics.Write(CaptureLogEvent.ClipboardResult, html == null ? "clipboard_record_large" : "ok");
                    if (html == null)
                    {
                        message += " " + Text("clipboard_record_large");
                        RhinoApp.WriteLine(Text("clipboard_record_large"));
                    }
                }
                return true;
            }
            catch (Exception error)
            {
                CaptureDiagnostics.Write(CaptureLogEvent.ClipboardResult, "clipboard_write_failed");
                message = HostCaptureText.Format("clipboard_write_failed", Chinese, error.GetType().Name + ": " + error.Message);
                RhinoApp.WriteLine(message);
                return false;
            }
        }
        static void OnEndCommand(object sender, CommandEventArgs args)
        {
            // No clipboard event subscription, timer, or polling. Exactly one read after this successful command.
            if (args.CommandEnglishName != "ViewCaptureToClipboard" || args.CommandResult != Result.Success) return;
            var doc = args.Document;
            if (doc == null || doc.Strings.GetValue(Setting) != "Yes") return;
            var ended = DateTime.UtcNow;
            RhinoApp.InvokeOnUiThread((Action)(() => {
                if ((DateTime.UtcNow - ended).TotalMilliseconds > 500 || doc.Strings.GetValue(Setting) != "Yes") return;
                try
                {
                    using (var image = Clipboard.GetImage())
                    {
                        if (image == null) { RhinoApp.WriteLine(HostCaptureText.Format("clipboard_unavailable", Chinese)); return; }
                        using (var bitmap = new Bitmap(image)) Send(doc, true, false, true, "clipboard_hook", bitmap);
                    }
                }
                catch (Exception error) { RhinoApp.WriteLine(HostCaptureText.Format("clipboard_unavailable", Chinese, error.GetType().Name + ": " + error.Message)); }
            }));
        }
    }
}
