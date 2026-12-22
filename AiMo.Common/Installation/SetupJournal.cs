// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Installation
{
    internal sealed class SetupStep
    {
        [JsonProperty(Required = Required.Always)] public string Kind { get; set; } = "";
        [JsonProperty(Required = Required.Always)] public bool Completed { get; set; }
        [JsonProperty(Required = Required.AllowNull)] public string? Key { get; set; }
        [JsonProperty(Required = Required.AllowNull)] public string? Name { get; set; }
        [JsonProperty(Required = Required.Always)] public bool KeyExisted { get; set; }
        [JsonProperty(Required = Required.Always)] public bool ValueExisted { get; set; }
        [JsonProperty(Required = Required.Always)] public int ValueKind { get; set; }
        [JsonProperty(Required = Required.AllowNull)] public JToken? Before { get; set; }
        [JsonProperty(Required = Required.AllowNull)] public string? After { get; set; }
        // Optional only for compatibility with earlier unpublished v1 journals.
        // Recovery refuses to overwrite a shortcut without exact desired bytes.
        public string? AfterBytes { get; set; }
    }

    internal sealed class SetupJournalRecord
    {
        [JsonProperty(Required = Required.Always)] public string Schema { get; set; } = "aimo.setup-transaction/v1";
        public string Operation { get; set; } = "install";
        [JsonProperty(Required = Required.Always)] public string Id { get; set; } = "";
        [JsonProperty(Required = Required.Always)] public long Revision { get; set; }
        [JsonProperty(Required = Required.Always)] public string Stage { get; set; } = "preparing";
        [JsonProperty(Required = Required.Always)] public string Destination { get; set; } = "";
        [JsonProperty(Required = Required.Always)] public string Version { get; set; } = "";
        [JsonProperty(Required = Required.Always)] public string ManifestHash { get; set; } = "";
        [JsonProperty(Required = Required.AllowNull)] public string? OldTreeHash { get; set; }
        [JsonProperty(Required = Required.AllowNull)] public string? NewTreeHash { get; set; }
        [JsonProperty(Required = Required.Always)] public string CreatedUtc { get; set; } = "";
        [JsonProperty(Required = Required.Always)] public List<SetupStep> Steps { get; set; } = new List<SetupStep>();
        public bool PublicShortcutSkipped { get; set; }
        public Dictionary<string, string?>? CleanupEntries { get; set; }

        [JsonIgnore] internal string Staging => Destination + ".staging-" + Id;
        [JsonIgnore] internal string Backup => Destination + ".backup-" + Id;
        [JsonIgnore] internal string Failed => Destination + ".failed-" + Id;
        [JsonIgnore] internal bool BlocksMutation => Stage != "committed" && Stage != "cleanup-pending" && Stage != "done" && Stage != "rolled-back";
    }

    /// <summary>Strict, bounded records; hashes detect corruption, ACLs provide trust.</summary>
    internal static class SetupJournalCodec
    {
        // Cleanup inventories of a ~19k-entry product tree are several MiB (body limit is MaxBytes / 2).
        internal const int MaxBytes = 32 * 1024 * 1024;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private static readonly string[] Stages = { "preparing", "prepared", "old-move-intent", "old-moved", "new-move-intent", "new-active", "registering", "verified", "committed", "cleanup-pending", "done", "rolling-back", "rolled-back", "recovery-required" };
        private static readonly JsonSerializerSettings Settings = new JsonSerializerSettings
        {
            MissingMemberHandling = MissingMemberHandling.Error, TypeNameHandling = TypeNameHandling.None,
            DateParseHandling = DateParseHandling.None, MaxDepth = 16,
        };

        internal static void ValidateId(string id)
        {
            if (id == null || !Regex.IsMatch(id, "^[a-f0-9]{32}$") || id.All(c => c == '0')) throw new InvalidDataException("Invalid transaction identity.");
        }

        internal static void Validate(SetupJournalRecord record)
        {
            ValidateId(record.Id);
            if (record.Operation != "install" && record.Operation != "uninstall") throw new InvalidDataException("Unknown setup operation.");
            bool removal = record.Operation == "uninstall";
            if (removal && (record.OldTreeHash == null || record.NewTreeHash != null)) throw new InvalidDataException("Removal must identify only the old tree.");
            if (removal && (record.Stage == "new-move-intent" || record.Stage == "new-active")) throw new InvalidDataException("Removal cannot activate a new tree.");
            if (record.Schema != "aimo.setup-transaction/v1" || record.Revision < 1 || !Stages.Contains(record.Stage)) throw new InvalidDataException("Unsupported transaction state.");
            if (record.Destination == null || !Regex.IsMatch(record.Destination, @"^[A-Za-z]:\\") ||
                !record.Destination.EndsWith(@"\AiMoOutput", StringComparison.OrdinalIgnoreCase) ||
                !SetupPolicy.SafeRelativeName(record.Destination.Substring(3).Replace('\\', '/')) ||
                record.Destination.Split('\\').Any(p => p.Equals(".aimo", StringComparison.OrdinalIgnoreCase))) throw new InvalidDataException("Invalid product root in journal.");
            if (record.Version == null || !Regex.IsMatch(record.Version, @"^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$") ||
                !DateTimeOffset.TryParseExact(record.CreatedUtc, "o", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var timestamp) || timestamp.Offset != TimeSpan.Zero) throw new InvalidDataException("Invalid transaction version/time.");
            Hash(record.ManifestHash);
            if (record.OldTreeHash != null) Hash(record.OldTreeHash);
            if (record.NewTreeHash != null) Hash(record.NewTreeHash);
            if (!removal && record.Stage != "preparing" && record.Stage != "rolling-back" && record.Stage != "rolled-back" && record.Stage != "recovery-required" && record.NewTreeHash == null)
                throw new InvalidDataException("Prepared transaction has no new tree identity.");
            if (record.Steps == null || record.Steps.Count > 64) throw new InvalidDataException("Too many transaction operations.");
            if (record.PublicShortcutSkipped && record.Steps.Any(s => s?.Kind == "shortcut" || s?.Kind == "shortcut-remove")) throw new InvalidDataException("Skipped shortcut cannot have a mutation intent.");
            foreach (var step in record.Steps)
            {
                if (step == null) throw new InvalidDataException("Null operation.");
                if (removal ? step.Kind != "move-old" && step.Kind != "registry-remove" && step.Kind != "shortcut-remove" : step.Kind.EndsWith("-remove", StringComparison.Ordinal))
                    throw new InvalidDataException("Operation kind does not belong to this transaction.");
                if (step.AfterBytes != null && (step.Kind != "shortcut" || Convert.FromBase64String(step.AfterBytes).Length > 65536 || step.AfterBytes.Length == 0))
                    throw new InvalidDataException("Invalid desired shortcut bytes.");
                if (step.Kind == "registry-remove")
                {
                    if (!step.KeyExisted || !step.ValueExisted || step.ValueKind != 1 || step.After != null || step.Before?.Type != JTokenType.String ||
                        step.Before.Value<string>() != ExpectedRegistryValue(record, step.Key, step.Name)) throw new InvalidDataException("Unowned registry removal.");
                }
                else if (step.Kind == "registry")
                {
                    if (step.After != ExpectedRegistryValue(record, step.Key, step.Name)) throw new InvalidDataException("Unexpected registry destination/value.");
                    if (step.ValueExisted && !step.KeyExisted) throw new InvalidDataException("Registry value without its key.");
                    if (step.ValueExisted) ValidateRegistryValue(step.ValueKind, step.Before);
                    else if (step.Before != null && step.Before.Type != JTokenType.Null) throw new InvalidDataException("Unexpected prior registry value.");
                }
                else if (step.Kind == "shortcut" || step.Kind == "shortcut-remove")
                {
                    if (step.Key != null || step.Name != null || step.After != record.Destination + @"\AiMo.Launcher.exe") throw new InvalidDataException("Unexpected shortcut operation.");
                    if (step.Before != null && step.Before.Type != JTokenType.Null)
                    {
                        if (step.Before.Type != JTokenType.String || Convert.FromBase64String(step.Before.Value<string>()!).Length > 65536) throw new InvalidDataException("Invalid shortcut snapshot.");
                    }
                    if (step.Kind == "shortcut-remove" && (step.Before?.Type != JTokenType.String || step.AfterBytes != null)) throw new InvalidDataException("Missing shortcut removal preimage.");
                }
                else if (step.Kind != "create-staging" && step.Kind != "move-old" && step.Kind != "move-new") throw new InvalidDataException("Unknown operation.");
                else if (step.Key != null || step.Name != null || (step.Before != null && step.Before.Type != JTokenType.Null) || step.After != null || step.ValueExisted || step.KeyExisted || step.ValueKind != 0)
                    throw new InvalidDataException("Unexpected directory operation fields.");
                if (step.Kind == "move-old" && record.OldTreeHash == null) throw new InvalidDataException("No old tree to move.");
            }
            if (new[] { "verified", "committed", "cleanup-pending", "done" }.Contains(record.Stage) &&
                (record.Steps.Any(s => !s.Completed) || record.Steps.Count(s => s.Kind == (removal ? "move-old" : "move-new")) != 1)) throw new InvalidDataException("Cannot commit incomplete operations.");
            if (record.CleanupEntries != null) SetupCleanupInventory.ValidateJournalInventory(record);
        }

        private static void Hash(string? hash)
        {
            if (hash == null || !Regex.IsMatch(hash, "^[a-f0-9]{64}$")) throw new InvalidDataException("Invalid content hash.");
        }

        private static void ValidateRegistryValue(int kind, JToken? value)
        {
            if (value == null || value.Type == JTokenType.Null || value.ToString(Formatting.None).Length > 131072) throw new InvalidDataException("Invalid registry snapshot.");
            switch (kind)
            {
                case 1: case 2: if (value.Type == JTokenType.String) return; break;
                case 4: if (value.Type == JTokenType.Integer && value.Value<long>() >= int.MinValue && value.Value<long>() <= int.MaxValue) return; break;
                case 11: if (value.Type == JTokenType.Integer) { value.Value<long>(); return; } break;
                case 7: if (value is JArray a && a.Count <= 1024 && a.All(v => v.Type == JTokenType.String)) return; break;
                case 3: case -1:
                    if (value.Type == JTokenType.String && Convert.FromBase64String(value.Value<string>()!).Length <= 65536) return;
                    break;
            }
            throw new InvalidDataException("Unsupported registry snapshot type.");
        }

        internal static string ExpectedRegistryValue(SetupJournalRecord record, string? key, string? name)
        {
            if (key == @"Software\AiMoOutput" && name == "InstallDir") return record.Destination;
            if (key == @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput")
            {
                switch (name)
                {
                    case "DisplayName": return "AiMoOutput";
                    case "DisplayVersion": return record.Version;
                    case "UninstallString": return SetupPolicy.QuoteArgument(record.Destination + @"\Uninstall.exe");
                    case "DisplayIcon": return record.Destination + @"\AiMo.Launcher.exe";
                }
            }
            foreach (string major in new[] { "7", "8" })
                if (key == @"Software\McNeel\Rhinoceros\" + major + @".0\Plug-ins\38d7b5db-b410-4490-b7b3-6bd7c21dfd0a")
                {
                    if (name == "Name") return "AiMo";
                    if (name == "FileName") return record.Destination + (major == "7" ? @"\net48\" : @"\net8\") + "AiMo.Rhino.rhp";
                }
            throw new InvalidDataException("Registry location is outside setup ownership.");
        }

        internal static byte[] Encode(SetupJournalRecord record)
        {
            Validate(record);
            byte[] body = Utf8.GetBytes(JsonConvert.SerializeObject(record, Settings));
            if (body.Length > MaxBytes / 2) throw new InvalidDataException("Journal too large.");
            string digest;
            using (var hash = SHA256.Create()) digest = BitConverter.ToString(hash.ComputeHash(body)).Replace("-", "").ToLowerInvariant();
            return Utf8.GetBytes(new JObject { ["schema"] = "aimo.setup-envelope/v1", ["sha256"] = digest, ["payload"] = Convert.ToBase64String(body) }.ToString(Formatting.None));
        }

        private static JObject Object(byte[] bytes)
        {
            if (bytes.Length == 0 || bytes.Length > MaxBytes) throw new InvalidDataException("Invalid journal size.");
            using (var reader = new JsonTextReader(new StringReader(Utf8.GetString(bytes))) { DateParseHandling = DateParseHandling.None, MaxDepth = 16 })
            {
                var result = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                if (reader.Read()) throw new InvalidDataException("Trailing journal content.");
                return result;
            }
        }

        internal static SetupJournalRecord Decode(byte[] bytes, string expectedId)
        {
            ValidateId(expectedId);
            var envelope = Object(bytes);
            if (envelope.Properties().Count() != 3 || (string?)envelope["schema"] != "aimo.setup-envelope/v1" ||
                envelope["sha256"]?.Type != JTokenType.String || envelope["payload"]?.Type != JTokenType.String) throw new InvalidDataException("Invalid journal envelope.");
            byte[] body = Convert.FromBase64String((string)envelope["payload"]!);
            if (body.Length > MaxBytes / 2) throw new InvalidDataException("Journal payload exceeds size limit.");
            string digest;
            using (var hash = SHA256.Create()) digest = BitConverter.ToString(hash.ComputeHash(body)).Replace("-", "").ToLowerInvariant();
            if (digest != (string?)envelope["sha256"]) throw new InvalidDataException("Journal checksum mismatch.");
            var record = Object(body).ToObject<SetupJournalRecord>(JsonSerializer.Create(Settings))!;
            if (record.Id != expectedId) throw new InvalidDataException("Journal identity/path mismatch.");
            Validate(record); return record;
        }
    }

    /// <summary>Portable atomic file persistence; the Windows edge supplies secure creation and path checks.</summary>
    internal sealed class SetupJournalStore
    {
        private readonly string root;
        private readonly Func<string, FileStream> create;
        private readonly Action<string> check;
        internal SetupJournalStore(string root, Func<string, FileStream> create, Action<string> check)
        { this.root = root; this.create = create; this.check = check; check(root); }

        private string Location(string id) { SetupJournalCodec.ValidateId(id); return Path.Combine(root, id + ".json"); }
        internal SetupJournalRecord Read(string id)
        {
            string path = Location(id); check(path);
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (stream.Length > SetupJournalCodec.MaxBytes) throw new InvalidDataException("Journal exceeds size limit.");
                using (var memory = new MemoryStream()) { stream.CopyTo(memory); return SetupJournalCodec.Decode(memory.ToArray(), id); }
            }
        }

        internal IReadOnlyList<SetupJournalRecord> ReadAll()
        {
            check(root);
            var records = new List<SetupJournalRecord>();
            foreach (string path in Directory.GetFileSystemEntries(root))
            {
                check(path);
                string name = Path.GetFileName(path);
                if (Regex.IsMatch(name, "^[a-f0-9]{32}\\.[a-f0-9]{32}\\.tmp$")) continue; // No live action follows an uncommitted initial temp record.
                if (!Regex.IsMatch(name, "^[a-f0-9]{32}\\.json$") || Directory.Exists(path)) throw new InvalidDataException("Unknown installer state entry.");
                if (records.Count >= 1024) throw new InvalidDataException("Installer journal retention limit reached.");
                records.Add(Read(name.Substring(0, 32)));
            }
            return records;
        }

        internal void Write(SetupJournalRecord record, long previousRevision)
        {
            byte[] bytes = SetupJournalCodec.Encode(record);
            if (record.Revision != previousRevision + 1) throw new InvalidDataException("Invalid journal revision advance.");
            string destination = Location(record.Id); check(root); check(destination);
            if (previousRevision == 0)
            {
                if (File.Exists(destination)) throw new IOException("Transaction already exists.");
            }
            else if (Read(record.Id).Revision != previousRevision) throw new IOException("Transaction was changed by another writer.");
            string temporary = Path.Combine(root, record.Id + "." + Guid.NewGuid().ToString("N") + ".tmp");
            check(temporary);
            try
            {
                using (var stream = create(temporary)) { stream.Write(bytes, 0, bytes.Length); stream.Flush(true); }
                check(temporary);
                if (previousRevision == 0) File.Move(temporary, destination);
                else File.Replace(temporary, destination, null);
                check(destination);
                // Flush the published file as well as the pre-rename temporary file.
                using (var published = new FileStream(destination, FileMode.Open, FileAccess.ReadWrite, FileShare.Read, 4096, FileOptions.WriteThrough)) published.Flush(true);
            }
            finally { if (File.Exists(temporary)) { check(temporary); File.Delete(temporary); } }
        }
    }

    internal sealed class SetupJournalSession
    {
        private readonly SetupJournalStore store;
        private SetupJournalRecord current;
        internal SetupJournalRecord Snapshot => SetupJournalCodec.Decode(SetupJournalCodec.Encode(current), current.Id);
        // Caller must hold the machine mutex. Never resume an in-memory snapshot:
        // publication may have succeeded even when the previous writer threw.
        internal SetupJournalSession(SetupJournalStore store, string id)
        {
            this.store = store;
            current = store.Read(id);
        }
        internal SetupJournalSession(SetupJournalStore store, SetupJournalRecord initial)
        {
            this.store = store;
            if (initial.Stage != "preparing" || initial.Steps.Count != 0 || initial.NewTreeHash != null) throw new InvalidDataException("A new transaction must start before any operation.");
            initial.Revision = 1;
            current = SetupJournalCodec.Decode(SetupJournalCodec.Encode(initial), initial.Id);
            store.Write(current, 0);
        }
        internal void Save(string stage, Action<SetupJournalRecord>? change = null)
        {
            if (!CanTransition(current.Stage, stage, current.Operation)) throw new InvalidDataException("Invalid setup state transition.");
            var next = Snapshot; next.Stage = stage; next.Revision++;
            change?.Invoke(next);
            if (next.Operation != current.Operation || next.Id != current.Id || next.Destination != current.Destination || next.Version != current.Version ||
                next.ManifestHash != current.ManifestHash || next.OldTreeHash != current.OldTreeHash || next.CreatedUtc != current.CreatedUtc || next.PublicShortcutSkipped != current.PublicShortcutSkipped)
                throw new InvalidDataException("Transaction identity changed.");
            if (current.NewTreeHash != null && next.NewTreeHash != current.NewTreeHash) throw new InvalidDataException("Prepared tree identity changed.");
            if (current.CleanupEntries != null)
            {
                if (next.CleanupEntries == null || !JToken.DeepEquals(JObject.FromObject(current.CleanupEntries), JObject.FromObject(next.CleanupEntries)))
                    throw new InvalidDataException("Cleanup ownership inventory changed.");
            }
            else if (next.CleanupEntries != null && (next.Stage != "cleanup-pending" || (current.Stage != "committed" && current.Stage != "cleanup-pending")))
                throw new InvalidDataException("Cleanup evidence must be registered after commit, before deletion.");
            if (next.Steps.Count < current.Steps.Count || next.Steps.Count > current.Steps.Count + 1) throw new InvalidDataException("Operation history changed.");
            for (int i = 0; i < current.Steps.Count; i++)
            {
                var oldStep = JObject.FromObject(current.Steps[i]); var newStep = JObject.FromObject(next.Steps[i]);
                if (i == current.Steps.Count - 1 && !current.Steps[i].Completed && next.Steps[i].Completed) newStep["Completed"] = false;
                if (!JToken.DeepEquals(oldStep, newStep)) throw new InvalidDataException("Operation history was rewritten.");
            }
            if (next.Steps.Count > current.Steps.Count && current.Steps.Any(s => !s.Completed)) throw new InvalidDataException("A prior intent has not completed.");
            next = SetupJournalCodec.Decode(SetupJournalCodec.Encode(next), next.Id);
            store.Write(next, current.Revision); current = next;
        }
        internal int Intent(string stage, SetupStep step)
        {
            int index = current.Steps.Count;
            if (step.Completed) throw new InvalidDataException("Intent cannot already be complete.");
            Save(stage, r => r.Steps.Add(step)); return index;
        }
        internal void Complete(string stage, int index) => Save(stage, r =>
        {
            if (index != r.Steps.Count - 1 || r.Steps[index].Completed) throw new InvalidDataException("Operation completion mismatch.");
            r.Steps[index].Completed = true;
        });

        private static bool CanTransition(string from, string to, string operation)
        {
            if (from == "done" || from == "rolled-back") return false;
            if (to == "recovery-required") return from != "committed" && from != "cleanup-pending";
            if (to == "rolling-back") return from != "committed" && from != "cleanup-pending";
            switch (from)
            {
                case "preparing": return to == "preparing" || to == "prepared";
                case "prepared": return to == "old-move-intent" || to == "new-move-intent";
                case "old-move-intent": return to == "old-moved";
                case "old-moved": return to == (operation == "uninstall" ? "registering" : "new-move-intent");
                case "new-move-intent": return to == "new-active";
                case "new-active": return to == "registering";
                case "registering": return to == "registering" || to == "verified";
                case "verified": return to == "committed";
                case "committed": return to == "cleanup-pending" || to == "done";
                case "cleanup-pending": return to == "cleanup-pending" || to == "done";
                case "rolling-back": return to == "rolled-back";
                default: return false;
            }
        }
    }
}
