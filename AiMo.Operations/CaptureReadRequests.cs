// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// Parameters AiMoSend passes to the read operations it calls in-process. Strict binding requires every
    /// non-nullable field (2026.10.20.1 failed on every send because Page lacked Offset), so the shared DTO
    /// parts are built here where Linux tests bind them.
    /// </summary>
    public static class CaptureReadRequests
    {
        public const int SelectionLimit = 1000;

        public static JObject SelectionPage() => JObject.FromObject(new PageRequest { Offset = 0, Limit = SelectionLimit });
    }
}
