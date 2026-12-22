// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace AiMo.Common.Operations
{
    /// <summary>One atomic IFC tag edit; binding validates the entire batch before host dispatch.</summary>
    public sealed class SetObjectUserStringsParameters : IValidatableParameters
    {
        public ObjectUserStringsEdit[] Items { get; set; } = Array.Empty<ObjectUserStringsEdit>();
        public void Validate()
        {
            if (Items == null || Items.Length == 0 || Items.Length > 200 || Items.Any(item => item == null))
                throw new ArgumentException("Items must contain 1–200 object edits.");
            if (Items.Select(item => item.Id).Distinct().Count() != Items.Length)
                throw new ArgumentException("Object ids must be distinct.");
            foreach (var item in Items) item.Validate();
        }
    }

    public sealed class ObjectUserStringsEdit : IValidatableParameters
    {
        static readonly Regex Key = new Regex(@"\A(IFC\.(Class|PredefinedType|Name)|AiMo\.(Function|Tag\.Source|Tag\.Fingerprint)|Pset_[A-Za-z0-9]+\.[A-Za-z0-9]+)\z");
        public Guid Id { get; set; }
        public Dictionary<string, string> Set { get; set; } = new Dictionary<string, string>();
        public Dictionary<string, string>? ExpectedPrevious { get; set; }
        public bool? MatchAllTags { get; set; }
        public string[] ExpectedAbsent { get; set; } = Array.Empty<string>();
        public string[] Delete { get; set; } = Array.Empty<string>();
        public bool MatchesPrevious(Func<string, string?> read, IEnumerable<string>? currentKeys = null) =>
            (ExpectedPrevious == null || ExpectedPrevious.All(pair => string.Equals(read(pair.Key), pair.Value, StringComparison.Ordinal)))
            && ExpectedAbsent.All(key => read(key) == null)
            && (MatchAllTags != true || currentKeys != null && currentKeys.Where(key => Key.IsMatch(key)).All(key => ExpectedPrevious!.ContainsKey(key) || string.IsNullOrEmpty(read(key))));
        public void Validate()
        {
            if (Id == Guid.Empty || Set == null || Delete == null || ExpectedAbsent == null) throw new ArgumentException("An object id and tag edits are required.");
            var keys = Set.Keys.Concat(Delete).ToArray();
            if (keys.Length == 0 || keys.Any(key => key == null || !Key.IsMatch(key))
                || keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() != keys.Length)
                throw new ArgumentException("Tag keys must be allowed, distinct and non-overlapping.");
            if (MatchAllTags == true && ExpectedPrevious == null) throw new ArgumentException("A complete comparison requires expected previous tags.");
            if (ExpectedPrevious != null && (ExpectedPrevious.Keys.Any(key => key == null || !Key.IsMatch(key))
                || ExpectedPrevious.Keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() != ExpectedPrevious.Count
                || ExpectedPrevious.Values.Any(value => value == null || value.Length > 4096)))
                throw new ArgumentException("Expected previous tags must use allowed, distinct keys and bounded values.");
            var expectedKeys = (ExpectedPrevious?.Keys.AsEnumerable() ?? Enumerable.Empty<string>()).Concat(ExpectedAbsent).ToArray();
            if (expectedKeys.Any(key => key == null || !Key.IsMatch(key)) || expectedKeys.Distinct(StringComparer.OrdinalIgnoreCase).Count() != expectedKeys.Length)
                throw new ArgumentException("Expected tags must use allowed, distinct and non-overlapping keys.");
            if (Set.Values.Any(value => string.IsNullOrWhiteSpace(value) || value.Length > 4096))
                throw new ArgumentException("Tag values must contain 1–4096 characters; use Delete to clear a tag.");
        }
    }

    public sealed class ObjectUserStringsPrevious
    {
        public Guid ObjectId { get; set; }
        public Dictionary<string, string?> Values { get; set; } = new Dictionary<string, string?>();
    }

    public sealed class SetObjectUserStringsResult
    {
        public int Written { get; set; }
        public ObjectUserStringsPrevious[] Previous { get; set; } = Array.Empty<ObjectUserStringsPrevious>();
    }
}
