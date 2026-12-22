// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Threading;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using AiMo.Common.Capture;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;
using Rhino;
using Rhino.Display;

namespace AiMo.Rhino.Operations
{
    /// <summary>Runs on Rhino's UI thread, reading only; transport runs after the snapshot is complete.</summary>
    internal static class HostCaptureBuilder
    {
        public static CaptureFrame Build(RhinoDoc doc, bool image, bool labels, bool selection, string trigger, Bitmap clipboard = null)
        {
            RhinoView view = doc.Views.ActiveView ?? throw new InvalidOperationException("view_capture_no_viewport");
            if (view is RhinoPageView) throw new InvalidOperationException("view_capture_page_viewport");
            var context = new RhinoOperationContext(doc, Guid.NewGuid(), RhinoOperations.Catalog, CancellationToken.None);
            JObject Read(string name, string version, JObject parameters) => JObject.FromObject(context.Catalog.Prepare(name, version, parameters).Invoke(context));
            var display = Read("get_display_state", "1.0.0", JObject.FromObject(new DisplayControlOperations.DisplayStateParameters { ViewportId = view.ActiveViewport.Id }));
            var viewport = (display["Viewports"] as JArray)?.SingleOrDefault() as JObject
                ?? throw new InvalidOperationException("view_capture_no_viewport");
            var selected = selection ? Read("get_selected_objects_info", "1.2.0", JObject.FromObject(new DocumentObjectOperations.GetSelectedObjectsParameters {
                IncludeScreenBoxes = true, IncludeSubObjects = true, IncludeGrips = true, IncludeLights = true,
                Page = CaptureReadRequests.SelectionPage().ToObject<PageRequest>(),
            })) : new JObject { ["Objects"] = new JArray(), ["TotalCount"] = 0, ["Truncated"] = false };
            var ids = new JArray(((JArray)selected["Objects"]!).Select(o => o["Id"]));
            // IFC H: use the existing read operation, not a second attribute-reading implementation.
            var details = ids.Count == 0 ? new JArray() : (JArray)Read("get_objects_info", "1.1.0", JObject.FromObject(new ObjectQueryOperations.GetObjectsInfoParameters {
                Ids = ids.ToObject<Guid[]>(), IncludeUserStrings = true, Limit = 1000,
            }))["Objects"]!;
            string png = null;
            int width = 0, height = 0, labelled = 0;
            if (clipboard != null)
            {
                width = clipboard.Width; height = clipboard.Height;
                CaptureRecordBuilder.LimitSize(ref width, ref height);
                using (var bitmap = new Bitmap(clipboard, new Size(width, height)))
                using (var bytes = new MemoryStream()) { bitmap.Save(bytes, ImageFormat.Png); png = Convert.ToBase64String(bytes.ToArray()); }
            }
            else if (image)
            {
                var capture = Read("capture_viewport", "1.1.0", JObject.FromObject(new AutomationHistoryViewportOperations.CaptureViewportParameters {
                    AnnotateIds = labels ? ids.Take(50).Select(value => value.ToObject<Guid>()).ToArray() : Array.Empty<Guid>(),
                    FitSelection = false, ZoomExtents = false,
                }));
                png = capture.Value<string>("PngBase64"); width = capture.Value<int>("Width"); height = capture.Value<int>("Height"); labelled = capture.Value<int>("AnnotatedCount");
            }
            var record = CaptureRecordBuilder.Build(new JObject {
                // The authenticated Connector replaces this local placeholder with its paired deviceId.
                ["deviceId"] = "local.capture", ["hostInstanceId"] = HostInstanceIdentity.Current,
                ["targetKind"] = "Rhino", ["documentId"] = RhinoDocumentIdentityMap.Shared.IdFor(doc.RuntimeSerialNumber),
            }, viewport, selected, details, RhinoApp.Version.ToString(), typeof(HostCaptureBuilder).Assembly.GetName().Version.ToString(),
                doc.ModelUnitSystem.ToString(), Guid.NewGuid(), trigger, DateTime.UtcNow.ToString("o"), width, height, labelled);
            return new CaptureFrame { Record = record, ImagePngBase64 = png };
        }
    }
}
