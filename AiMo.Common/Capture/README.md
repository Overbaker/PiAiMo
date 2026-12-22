# Send a Rhino view to AiMo

Open AiMo Launcher and connect, focus the destination task area in the workbench,
then click **AiMoSend** on the AiMo toolbar or run `AiMoSend` in a model viewport.
The command sends the current view and selection without changing either.

Use `_-AiMoSend _Image=No _Enter` for selection only, or
`_-AiMoSend _Labels=Yes _Enter` to label up to 50 selected objects.
`_-AiMoSend _OnCapture=Yes _Enter` explicitly enables sending after
`ViewCaptureToClipboard` for this document. Set it to `No` to disable it.
No other clipboard activity is observed. When AiMo is absent, this secondary
clipboard entry asks you to connect and repeat; it does not write a host spool.

**Ctrl+Shift+C** captures the active Rhino model viewport even while the browser is
focused. Press **Ctrl+V** on the AiMo canvas to paste its image, camera and selection.
AiMoSend and the toolbar also copy before attempting delivery. If the hotkey is
occupied, AiMo tries Ctrl+Win+A, then Ctrl+Shift+Win+A, and reports the active
combination. Existing user-defined combinations are preserved.
`_-AiMoSend _Hotkey=Off _Enter` disables it for this user across Rhino sessions;
set `Hotkey=On` to enable it. No keyboard hook is installed.

The clipboard contains Bitmap, PNG and CF_HTML with a base64url v2 record. Records
larger than 512 KiB fall back to ordinary image paste. `Image=No` still copies the
image but sends only the selection record. Push failure does not clear the clipboard.

Ordinary sends queue in the current user's protected Connector directory. If
Connector is absent, up to 20 frames (12 MiB each, 240 MiB total) can wait in
`%LOCALAPPDATA%\AiMo\capture-spool`. Open Launcher to deliver them. Connector
retains at most 200 captures / 500 MiB for seven days and removes image bytes
after Cloud confirms storage. C# tests are pure and require no Rhino process.
