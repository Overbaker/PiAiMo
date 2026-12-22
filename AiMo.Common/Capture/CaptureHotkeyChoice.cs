// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Globalization;

namespace AiMo.Common.Capture
{
    public enum CaptureHotkeyAction { Bind, On, Off }

    /// <summary>Host-neutral parser. Virtual-key/modifier values are data, with no Windows dependency.</summary>
    public sealed class CaptureHotkeyChoice
    {
        // Default for new users; an explicitly saved combination takes precedence.
        public const string DefaultCombination = "Ctrl+Shift+C";
        public static readonly string[] FallbackCombinations = { "Ctrl+Win+A", "Ctrl+Shift+Win+A" };
        public CaptureHotkeyAction Action { get; }
        public uint Modifiers { get; }
        public uint Key { get; }
        public string Combination { get; }

        CaptureHotkeyChoice(CaptureHotkeyAction action, uint modifiers, uint key, string combination)
        { Action = action; Modifiers = modifiers; Key = key; Combination = combination; }

        public static bool TryParse(string? text, out CaptureHotkeyChoice? choice, out string error)
        {
            choice = null;
            error = "hotkey_invalid";
            string input = (text ?? "").Trim();
            if (input.Equals("On", StringComparison.OrdinalIgnoreCase) || input.Equals("Off", StringComparison.OrdinalIgnoreCase))
            {
                bool on = input.Equals("On", StringComparison.OrdinalIgnoreCase);
                choice = new CaptureHotkeyChoice(on ? CaptureHotkeyAction.On : CaptureHotkeyAction.Off, 0, 0, on ? "On" : "Off");
                error = "";
                return true;
            }
            if (input.Length == 0 || input.Length > 64) return false;
            string[] parts = input.Split('+');
            uint modifiers = 0;
            for (int i = 0; i < parts.Length - 1; i++)
            {
                uint flag;
                switch (parts[i].Trim().ToUpperInvariant())
                {
                    case "CTRL": flag = 2; break;
                    case "ALT": flag = 1; break;
                    case "SHIFT": flag = 4; break;
                    case "WIN": flag = 8; break;
                    default: return false;
                }
                if ((modifiers & flag) != 0) return false;
                modifiers |= flag;
            }
            string keyName = parts[parts.Length - 1].Trim().ToUpperInvariant();
            uint key;
            if (keyName.Length == 1 && ((keyName[0] >= 'A' && keyName[0] <= 'Z') || (keyName[0] >= '0' && keyName[0] <= '9')))
                key = keyName[0];
            else if (keyName.StartsWith("F", StringComparison.Ordinal) &&
                int.TryParse(keyName.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out int function) &&
                function >= 1 && function <= 24 && keyName == "F" + function.ToString(CultureInfo.InvariantCulture))
                key = (uint)(0x70 + function - 1);
            else return false; // Includes Del, Esc and every PrintScreen spelling/variant.

            if (modifiers == 0 && (key < 0x7c || key > 0x87)) return false; // Only F13–F24 can stand alone.
            if (((modifiers & 8) != 0 && key == 'L') ||
                ((modifiers & 1) != 0 && key == 0x73) ||
                ((modifiers & 12) == 12 && key == 'S'))
            {
                error = "hotkey_reserved";
                return false;
            }
            var normalized = new List<string>();
            if ((modifiers & 2) != 0) normalized.Add("Ctrl");
            if ((modifiers & 1) != 0) normalized.Add("Alt");
            if ((modifiers & 4) != 0) normalized.Add("Shift");
            if ((modifiers & 8) != 0) normalized.Add("Win");
            normalized.Add(keyName);
            choice = new CaptureHotkeyChoice(CaptureHotkeyAction.Bind, modifiers, key, string.Join("+", normalized));
            error = "";
            return true;
        }

        /// <summary>Combinations to try, in order, after this one is already registered elsewhere (Win32 1409).</summary>
        public IEnumerable<string> FallbacksAfter(int win32Error)
        {
            if (Action != CaptureHotkeyAction.Bind || win32Error != 1409) yield break;
            int index = Array.IndexOf(FallbackCombinations, Combination);
            for (int i = index + 1; i < FallbackCombinations.Length; i++) yield return FallbackCombinations[i];
        }
    }
}
