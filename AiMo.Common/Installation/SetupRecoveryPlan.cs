// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;

namespace AiMo.Common.Installation
{
    internal sealed class SetupRecoveryPlan
    {
        internal bool MoveNewAside { get; private set; }
        internal bool RestoreOld { get; private set; }

        // Null is an absent directory, not an unreadable or partially hashed tree.
        // The observer must reject links, insecure ACLs and IO errors beforehand.
        internal static SetupRecoveryPlan Create(SetupJournalRecord record, string? destination,
            string? staging, string? backup, string? failed)
        {
            SetupJournalCodec.Validate(record);
            if (new[] { "committed", "cleanup-pending", "done" }.Contains(record.Stage))
                throw new InvalidOperationException("Committed installation cannot be rolled back.");
            bool oldIntent = record.Steps.Any(s => s.Kind == "move-old");
            bool newIntent = record.Steps.Any(s => s.Kind == "move-new");
            if (record.Steps.Count(s => s.Kind == "move-old") > 1 || record.Steps.Count(s => s.Kind == "move-new") > 1)
                throw new InvalidDataException("Ambiguous directory operation history.");
            if (backup != null && (!oldIntent || backup != record.OldTreeHash)) throw Conflict();
            if (failed != null && (!newIntent || failed != record.NewTreeHash)) throw Conflict();
            if (staging != null && !record.Steps.Any(s => s.Kind == "create-staging")) throw Conflict();
            // An interrupted copy has no complete digest yet. Preserve it; never
            // treat its contents as a prepared new version or delete them here.
            if (staging != null && record.NewTreeHash != null && staging != record.NewTreeHash) throw Conflict();
            if (staging != null && failed != null) throw Conflict();

            var plan = new SetupRecoveryPlan();
            if (record.OldTreeHash != null && backup == null)
            {
                if (destination != record.OldTreeHash) throw Conflict();
                return plan; // old never moved, or a previous recovery restored it
            }
            if (destination != null)
            {
                if (!newIntent || destination != record.NewTreeHash || staging != null || failed != null) throw Conflict();
                plan.MoveNewAside = true;
            }
            plan.RestoreOld = backup != null;
            return plan;
        }

        private static IOException Conflict() => new IOException("Recovery directory evidence conflicts; preserve all files.");
    }
}
