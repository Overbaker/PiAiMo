// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using AiMo.Grasshopper.Operations;
using AiMo.Host.Runtime;
using Grasshopper;
using Grasshopper.Kernel;
using Rhino;

namespace AiMo.Grasshopper.Pipeline
{
    /// <summary>Reattach on reopen; the marker and native persistent reference IDs are saved in the GH file.</summary>
    static class GhReferenceMonitor
    {
        internal const string Marker = "AiMo.ParameterReferences.v1";
        sealed class Binding { public uint Serial; }
        static readonly ConditionalWeakTable<GH_Document, Binding> Bindings = new ConditionalWeakTable<GH_Document, Binding>();
        static bool started;
        public static void Start()
        {
            if (started) return;
            started = true;
            Instances.DocumentServer.DocumentAdded += (_, document) => Attach(document);
            Instances.DocumentServer.DocumentRemoved += (_, document) =>
            {
                document.SolutionStart -= Reload;
                document.SolutionEnd -= Report;
                Bindings.Remove(document);
            };
            foreach (var document in Instances.DocumentServer.ToArray()) Attach(document);
        }
        static void Attach(GH_Document document)
        {
            document.SolutionStart -= Reload;
            document.SolutionStart += Reload;
            document.SolutionEnd -= Report;
            document.SolutionEnd += Report;
        }
        public static void Bind(GH_Document document, RhinoDoc rhino)
        {
            Attach(document);
            Bindings.GetOrCreateValue(document).Serial = rhino.RuntimeSerialNumber;
        }
        static RhinoDoc Resolve(GH_Document document)
        {
            if (Bindings.TryGetValue(document, out var binding))
                return RhinoDoc.OpenDocuments().FirstOrDefault(d => d.RuntimeSerialNumber == binding.Serial);
            return GhDocumentAssociations.Resolve(document);
        }
        static IEnumerable<IGH_Param> Parameters(GH_Document document) => document.Objects
            .SelectMany(item => item is IGH_Component component ? component.Params.Input.AsEnumerable() :
                item is IGH_Param parameter ? new[] { parameter } : Enumerable.Empty<IGH_Param>())
            .Where(p => p.SourceCount == 0 && document.ValueTable.GetValue(Marker + p.InstanceGuid, false));

        static void Reload(object sender, GH_SolutionEventArgs args)
        {
            var rhino = Resolve(args.Document);
            foreach (var parameter in Parameters(args.Document))
            {
                var target = GhParameterReferenceOperations.ReferenceTarget.For(parameter);
                if (target == null) continue;
                foreach (var reference in target.Read().Where(r => r != null && r.IsReferencedGeometry))
                {
                    reference.ClearCaches();
                    if (rhino != null) reference.LoadGeometry(rhino);
                }
                parameter.ExpireSolution(false);
            }
        }
        static void Report(object sender, GH_SolutionEventArgs args)
        {
            var rhino = Resolve(args.Document);
            foreach (var parameter in Parameters(args.Document))
            {
                var target = GhParameterReferenceOperations.ReferenceTarget.For(parameter);
                if (target == null) continue;
                var ids = target.Read().Where(r => r != null && r.IsReferencedGeometry).Select(r => r.ReferenceID).ToArray();
                foreach (var message in GhParameterReferencePolicy.MissingReferenceMessages(ids, id => rhino != null && rhino.Objects.FindId(id) != null))
                    parameter.AddRuntimeMessage(GH_RuntimeMessageLevel.Error, message);
            }
        }
    }
}
