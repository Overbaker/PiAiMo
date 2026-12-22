// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Installation
{
    internal enum SetupRestoreDecision { AlreadyRestored, RestoreBefore, Conflict }

    /// <summary>Pure compare-before-restore policy. The Windows executor must
    /// observe and apply under the installation mutex; no write is authorized
    /// merely because an intent was marked completed.</summary>
    internal static class SetupMetadataRecovery
    {
        internal static SetupRestoreDecision Registry(SetupJournalRecord record, int index,
            bool valueExists, int valueKind, JToken? value)
        {
            SetupJournalCodec.Validate(record);
            if (index < 0 || index >= record.Steps.Count || (record.Steps[index].Kind != "registry" && record.Steps[index].Kind != "registry-remove"))
                throw new InvalidDataException("Not a registry recovery operation.");
            if (record.Stage == "committed" || record.Stage == "cleanup-pending" ||
                record.Stage == "done") throw new InvalidOperationException("Committed metadata cannot be rolled back.");
            var step = record.Steps[index];
            if (step.Kind == "registry-remove")
                return !valueExists ? SetupRestoreDecision.RestoreBefore : valueKind == step.ValueKind && JToken.DeepEquals(value, step.Before)
                    ? SetupRestoreDecision.AlreadyRestored : SetupRestoreDecision.Conflict;
            if (!valueExists)
                return step.ValueExisted ? SetupRestoreDecision.Conflict : SetupRestoreDecision.AlreadyRestored;
            if (step.ValueExisted && valueKind == step.ValueKind && JToken.DeepEquals(value, step.Before))
                return SetupRestoreDecision.AlreadyRestored;
            // Installer writes REG_SZ only. An equal expanded string or another
            // registry kind is not evidence that this transaction owns the value.
            if (valueKind == 1 && value?.Type == JTokenType.String &&
                string.Equals(value.Value<string>(), step.After, StringComparison.Ordinal))
                return SetupRestoreDecision.RestoreBefore;
            return SetupRestoreDecision.Conflict;
        }
    }
}
