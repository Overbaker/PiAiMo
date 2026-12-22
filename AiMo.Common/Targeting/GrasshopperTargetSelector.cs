// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Transport;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Targeting
{
    public sealed class GrasshopperDocumentCandidate
    {
        public Guid DocumentId { get; set; }
        public string DocumentName { get; set; } = "";
        public bool IsActive { get; set; }

        public string Describe()
        {
            string safeName = string.IsNullOrWhiteSpace(DocumentName) ? "(Unnamed GH Document)" : DocumentName;
            string activeMarker = IsActive ? " (active)" : "";
            return $"Doc={safeName} [{DocumentId}]{activeMarker}";
        }
    }

    public sealed class GrasshopperControllerCandidate
    {
        public Guid DocumentId { get; set; }
        public string DocumentName { get; set; } = "";
        public Guid InstanceId { get; set; }
        public string DisplayTag { get; set; } = "";
        public long RegistrationOrder { get; set; }

        public string Describe()
        {
            string safeName = string.IsNullOrWhiteSpace(DocumentName) ? "(Unnamed GH Document)" : DocumentName;
            return $"{DisplayTag} | Doc={safeName} [{DocumentId}] | Instance={InstanceId}";
        }
    }

    public sealed class GrasshopperTargetSelection
    {
        public string StatusCode { get; set; } = ControlPipeProtocol.StatusReady;
        public string Detail { get; set; } = "";
        public Guid SelectedDocumentId { get; set; }
        public Guid SelectedInstanceId { get; set; }
        public bool CreateWorkController { get; set; }
    }

    public static class GrasshopperTargetSelector
    {
        public static GrasshopperTargetSelection Resolve(
            IEnumerable<GrasshopperDocumentCandidate> documents,
            IEnumerable<GrasshopperControllerCandidate> controllers,
            string targetInstanceId,
            string targetDocumentId,
            string targetDocumentName)
        {
            List<GrasshopperDocumentCandidate> documentList = (documents ?? Enumerable.Empty<GrasshopperDocumentCandidate>())
                .GroupBy(x => x.DocumentId)
                .Select(x => x.First())
                .ToList();
            List<GrasshopperControllerCandidate> controllerList = (controllers ?? Enumerable.Empty<GrasshopperControllerCandidate>())
                .OrderBy(x => x.RegistrationOrder)
                .ToList();

            bool hasInstanceId = !string.IsNullOrWhiteSpace(targetInstanceId);
            bool hasDocumentId = !string.IsNullOrWhiteSpace(targetDocumentId);
            Guid parsedInstanceId = Guid.Empty;

            if (hasInstanceId && !Guid.TryParse(targetInstanceId, out parsedInstanceId))
            {
                return Failure(ControlPipeProtocol.StatusInvalidTargetInstanceId);
            }
            if (hasInstanceId && !hasDocumentId && string.IsNullOrWhiteSpace(targetDocumentName))
            {
                List<GrasshopperControllerCandidate> matchedControllers = controllerList
                    .Where(x => x.InstanceId == parsedInstanceId)
                    .ToList();
                if (matchedControllers.Count == 0)
                {
                    return Failure(ControlPipeProtocol.StatusTargetAiMoGHNotFound, targetInstanceId);
                }
                if (matchedControllers.Select(x => x.DocumentId).Distinct().Count() > 1)
                {
                    return Failure(ControlPipeProtocol.StatusDuplicateTargetInstanceAcrossDocuments, DescribeControllers(matchedControllers));
                }
                targetDocumentId = matchedControllers[0].DocumentId.ToString();
            }
            GrasshopperTargetSelection documentSelection = ResolveDocument(
                documentList, targetDocumentId, targetDocumentName);
            if (documentSelection.StatusCode != ControlPipeProtocol.StatusReady) return documentSelection;
            GrasshopperDocumentCandidate selectedDocument = documentList.First(
                x => x.DocumentId == documentSelection.SelectedDocumentId);

            List<GrasshopperControllerCandidate> controllersInDocument = controllerList
                .Where(x => x.DocumentId == selectedDocument.DocumentId)
                .ToList();

            if (hasInstanceId)
            {
                GrasshopperControllerCandidate? matchedController = controllersInDocument
                    .FirstOrDefault(x => x.InstanceId == parsedInstanceId);
                if (matchedController == null)
                {
                    return Failure(ControlPipeProtocol.StatusTargetAiMoGHNotFound, targetInstanceId);
                }
                return Ready(matchedController);
            }

            // Every AiMoGH on a canvas is a work controller. Creating one is code-lane work only.
            if (controllersInDocument.Count == 1) return Ready(controllersInDocument[0]);
            if (controllersInDocument.Count > 1)
            {
                return Failure(ControlPipeProtocol.StatusMultipleAiMoGHRegisteredInDocument, DescribeControllers(controllersInDocument));
            }

            return new GrasshopperTargetSelection()
            {
                StatusCode = ControlPipeProtocol.StatusReady,
                Detail = $"Target document has no AiMoGH component. A new work AiMoGH will be created.\r\n{selectedDocument.Describe()}",
                SelectedDocumentId = selectedDocument.DocumentId,
                SelectedInstanceId = Guid.Empty,
                CreateWorkController = true,
            };
        }

        /// <summary>The document rule shared by code and componentless operation sessions.</summary>
        public static GrasshopperTargetSelection ResolveDocument(
            IEnumerable<GrasshopperDocumentCandidate> documents,
            string targetDocumentId, string targetDocumentName)
        {
            List<GrasshopperDocumentCandidate> candidates = (documents ?? Enumerable.Empty<GrasshopperDocumentCandidate>())
                .GroupBy(x => x.DocumentId).Select(x => x.First()).ToList();
            GrasshopperDocumentCandidate? selected;
            if (!string.IsNullOrWhiteSpace(targetDocumentId))
            {
                if (!Guid.TryParse(targetDocumentId, out Guid id))
                    return Failure(ControlPipeProtocol.StatusInvalidTargetDocumentId);
                selected = candidates.FirstOrDefault(x => x.DocumentId == id);
                if (selected == null) return Failure(ControlPipeProtocol.StatusTargetDocumentNotFound, targetDocumentId);
            }
            else if (!string.IsNullOrWhiteSpace(targetDocumentName))
            {
                var matches = candidates.Where(x => string.Equals(x.DocumentName ?? "", targetDocumentName,
                    StringComparison.OrdinalIgnoreCase)).ToList();
                if (matches.Count == 0) return Failure(ControlPipeProtocol.StatusTargetDocumentNotFound, targetDocumentName);
                if (matches.Count > 1) return Failure(ControlPipeProtocol.StatusAmbiguousTargetDocumentName, DescribeDocuments(matches));
                selected = matches[0];
            }
            else
            {
                if (candidates.Count == 0) return Failure(ControlPipeProtocol.StatusNoAiMoGHRegistered);
                if (candidates.Count > 1)
                    return Failure(ControlPipeProtocol.StatusMultipleAiMoGHRegistered, DescribeDocuments(candidates));
                selected = candidates[0];
            }
            return new GrasshopperTargetSelection()
            {
                StatusCode = ControlPipeProtocol.StatusReady,
                SelectedDocumentId = selected.DocumentId,
                Detail = selected.Describe(),
            };
        }

        static GrasshopperTargetSelection Failure(string code, string detail = "")
        {
            return new GrasshopperTargetSelection()
            {
                StatusCode = code,
                Detail = detail,
            };
        }

        static GrasshopperTargetSelection Ready(GrasshopperControllerCandidate controller)
        {
            return new GrasshopperTargetSelection()
            {
                StatusCode = ControlPipeProtocol.StatusReady,
                Detail = controller.Describe(),
                SelectedDocumentId = controller.DocumentId,
                SelectedInstanceId = controller.InstanceId,
            };
        }

        static string DescribeDocuments(IEnumerable<GrasshopperDocumentCandidate> documents)
        {
            return string.Join(Environment.NewLine, documents.Select(x => x.Describe()));
        }

        static string DescribeControllers(IEnumerable<GrasshopperControllerCandidate> controllers)
        {
            return string.Join(Environment.NewLine, controllers.Select(x => x.Describe()));
        }
    }
}
