// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Capture
{
    /// <summary>Pure mapping from read-only operation DTOs to the frozen v2 record.</summary>
    public static class CaptureRecordBuilder
    {
        static bool Finite(JToken? value) => value != null
            && (value.Type == JTokenType.Integer || value.Type == JTokenType.Float)
            && !double.IsNaN((double)value) && !double.IsInfinity((double)value);
        static JObject? Point(JToken? value) => value is JObject point
            && Finite(point["X"]) && Finite(point["Y"]) && Finite(point["Z"])
            ? new JObject { ["x"] = point["X"], ["y"] = point["Y"], ["z"] = point["Z"] } : null;
        static string Bounded(string? value, string fallback, int limit)
        {
            string text = string.IsNullOrWhiteSpace(value) ? fallback : value!;
            if (text.Length <= limit) return text;
            return text.Substring(0, char.IsHighSurrogate(text[limit - 1]) ? limit - 1 : limit);
        }
        /// <summary>Viewport fallback or bitmap resize dimensions; preserve aspect, with at least one pixel per edge.</summary>
        public static void LimitSize(ref int width, ref int height)
        {
            width = Math.Max(1, width); height = Math.Max(1, height);
            double scale = Math.Min(1.0, 4096.0 / Math.Max(width, height));
            width = Math.Max(1, (int)Math.Round(width * scale));
            height = Math.Max(1, (int)Math.Round(height * scale));
        }
        public static JObject Build(JObject document, JObject viewport, JObject selection, JArray details,
            string productVersion, string adapterVersion, string units, Guid captureId, string trigger,
            string capturedAt, int width, int height, int labelled, string? namedView = null)
        {
            if (viewport == null) throw new InvalidOperationException("view_capture_no_viewport");
            if (viewport.Value<bool>("IsPageView")) throw new InvalidOperationException("view_capture_page_viewport");
            if (!viewport.Value<bool>("CameraValid")) throw new InvalidOperationException("view_capture_camera_invalid");
            string? projection = viewport.Value<string>("Projection");
            if (projection != "Parallel" && projection != "Perspective" && projection != "TwoPointPerspective")
                throw new InvalidOperationException("view_capture_projection_invalid");
            // Positive dimensions describe the actual bitmap. Never lie about its dimensions.
            if (width > 0 && height > 0)
            {
                if (width > 4096 || height > 4096) throw new InvalidOperationException("frame_too_large");
            }
            else
            {
                width = viewport.Value<int>("Width"); height = viewport.Value<int>("Height");
                LimitSize(ref width, ref height);
            }
            var objects = new JArray();
            foreach (JObject item in ((JArray)selection["Objects"]!).Take(1000))
            {
                var result = new JObject { ["id"] = item["Id"],
                    ["type"] = Bounded(item.Value<string>("ObjectType"), "Unknown", 128),
                    ["layer"] = Bounded(item.Value<string>("Layer"), "", 1024), ["name"] = Bounded(item.Value<string>("Name"), "", 512) };
                var min = Point(item["BoundingBoxMin"]); var max = Point(item["BoundingBoxMax"]);
                if (min != null && max != null) result["bbox"] = new JObject { ["min"] = min, ["max"] = max };
                if (item["ScreenBox"] is JObject box)
                {
                    // DescribeSelection projects into the original viewport, not the resized PNG.
                    double basisWidth = viewport.Value<double>("Width"), basisHeight = viewport.Value<double>("Height");
                    var clipped = ScreenBoxes.Clip(new[] {
                        new ScreenPoint(box.Value<double>("X"), box.Value<double>("Y")),
                        new ScreenPoint(box.Value<double>("X") + box.Value<double>("W"), box.Value<double>("Y") + box.Value<double>("H"))
                    }, basisWidth, basisHeight);
                    var normalized = ScreenBoxes.Normalize(clipped, basisWidth, basisHeight);
                    if (normalized != null) result["screenBox"] = new JObject { ["x"] = normalized.X, ["y"] = normalized.Y, ["w"] = normalized.W, ["h"] = normalized.H };
                }
                var strings = details.OfType<JObject>().FirstOrDefault(x => (string?)x["Id"] == (string?)item["Id"])?["UserStrings"] as JObject;
                if (strings != null)
                {
                    var tags = new JObject();
                    foreach (var tag in strings.Properties().Where(p => Regex.IsMatch(p.Name, @"^(IFC\.(Class|PredefinedType|Name)|AiMo\.(Function|Tag\.Source|Tag\.Fingerprint)|Pset_[A-Za-z0-9]+\.[A-Za-z0-9]+)$")))
                        if (tag.Value.Type == JTokenType.String && !string.IsNullOrWhiteSpace((string?)tag.Value) && ((string)tag.Value!).Length <= 4096) tags[tag.Name] = tag.Value;
                    if (tags.Count > 0) result["tags"] = tags;
                }
                objects.Add(result);
            }
            var camera = new JObject {
                ["location"] = Point(viewport["CameraLocation"]) ?? throw new InvalidOperationException("view_capture_camera_invalid"),
                ["target"] = Point(viewport["CameraTarget"]) ?? throw new InvalidOperationException("view_capture_camera_invalid"),
                ["up"] = Point(viewport["CameraUp"]) ?? throw new InvalidOperationException("view_capture_camera_invalid") };
            if (Finite(viewport["LensLengthMillimeters"]) && (double)viewport["LensLengthMillimeters"]! > 0)
                camera["lensLengthMillimeters"] = viewport["LensLengthMillimeters"];
            var displayMode = new JObject { ["name"] = Bounded(viewport.Value<string>("DisplayMode"), "Unknown", 256) };
            if (viewport["DisplayModeId"] != null && viewport["DisplayModeId"]!.Type != JTokenType.Null)
                displayMode["id"] = viewport["DisplayModeId"];
            var view = new JObject { ["kind"] = "model" };
            if (!string.IsNullOrWhiteSpace(namedView)) view["namedView"] = Bounded(namedView, "", 256);
            var record = new JObject {
                ["schemaVersion"] = "aimo/view-capture/v2", ["document"] = document,
                ["viewportId"] = viewport["Id"], ["viewportName"] = Bounded(viewport.Value<string>("Name"), "Viewport", 256),
                ["displayMode"] = displayMode,
                ["projection"] = projection, ["camera"] = camera,
                ["size"] = new JObject { ["width"] = width, ["height"] = height },
                ["selection"] = new JObject { ["objects"] = objects, ["total"] = selection["TotalCount"],
                    ["truncated"] = selection.Value<bool>("Truncated") || ((JArray)selection["Objects"]!).Count > 1000,
                    ["subObjects"] = (selection["SubObjects"] as JArray)?.Count ?? 0,
                    ["grips"] = (selection["Grips"] as JArray)?.Sum(g => (g["GripIndices"] as JArray)?.Count ?? 0) ?? 0 },
                ["labelled"] = labelled, ["capturedAt"] = capturedAt, ["captureId"] = captureId.ToString(), ["trigger"] = trigger,
                ["host"] = new JObject { ["product"] = "Rhino", ["productVersion"] = Bounded(productVersion, "Unknown", 128), ["adapterVersion"] = Bounded(adapterVersion, "Unknown", 128) },
                ["units"] = new JObject { ["model"] = Bounded(units, "Unknown", 128) }, ["view"] = view,
            };
            // Optional absent facts were omitted above; a remaining null is a required-field failure.
            var missing = record.Descendants().FirstOrDefault(token => token.Type == JTokenType.Null);
            if (missing != null) throw new InvalidOperationException("record_invalid: " + missing.Path + " is required");
            return record;
        }
    }
}
