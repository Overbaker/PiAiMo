// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;

namespace AiMo.Host.Runtime
{
    public static class GhPreviewPolicy
    {
        public static bool HiddenAfterPreparation(bool hidden, bool capable, bool? showHidden) =>
            hidden && !(capable && showHidden == true);

        public static bool CanFrame(bool capable, bool hidden, bool locked) => capable && !hidden && !locked;

        public static void RequireActiveDocument(uint boundSerial, uint? activeSerial)
        {
            if (activeSerial != boundSerial)
                throw new OperationRefusalException("gh_preview_document_inactive",
                    "Activate the session-bound Rhino document, then use gh_prepare_preview before capturing; capture does not switch documents.");
        }
    }
}
