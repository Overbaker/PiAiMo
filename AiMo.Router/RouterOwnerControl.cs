// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Common.Router;

namespace AiMo.Router
{
    public enum RouterOwnerControlReason { ShutdownRequested, InputClosed }

    /// <summary>Only the launching process owns this inherited stream; it is not a wire-v3 endpoint.</summary>
    public static class RouterOwnerControl
    {
        public const int MaxLineCharacters = 256;

        public static async Task<RouterOwnerControlReason> WaitAsync(TextReader input, CancellationToken stop)
        {
            ArgumentNullException.ThrowIfNull(input);
            var line = new StringBuilder();
            var buffer = new char[64];
            while (true)
            {
                int count = await input.ReadAsync(buffer.AsMemory(), stop).ConfigureAwait(false);
                if (count == 0) return RouterOwnerControlReason.InputClosed;
                for (int index = 0; index < count; index++)
                {
                    char value = buffer[index];
                    if (value == '\n')
                    {
                        if (line.ToString().TrimEnd('\r') == RouterStartSpec.ShutdownCommand)
                            return RouterOwnerControlReason.ShutdownRequested;
                        throw new InvalidDataException("Invalid Router owner control command.");
                    }
                    if (line.Length >= MaxLineCharacters) throw new InvalidDataException("Router owner control line is too long.");
                    line.Append(value);
                }
            }
        }

        public static async Task WaitForEitherAsync(Task processExit, Task controlExit)
        {
            Task completed = await Task.WhenAny(processExit, controlExit).ConfigureAwait(false);
            await completed.ConfigureAwait(false);
        }
    }
}
