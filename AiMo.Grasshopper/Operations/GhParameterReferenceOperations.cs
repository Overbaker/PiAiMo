// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Operations;
using AiMo.Host.Runtime;
using Grasshopper.Kernel;
using Grasshopper.Kernel.Types;
using Rhino;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>Persistent Rhino references, never internalized geometry copies.</summary>
    sealed class GhParameterReferenceOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        public sealed class Parameters : IValidatableParameters
        {
            public Guid InstanceId { get; set; }
            /// <summary>Component input index; omitted selects input zero. Ignored for standalone parameters.</summary>
            public int? PortIndex { get; set; }
            /// <summary>Object IDs in the bound Rhino document. Omitted/empty performs no write.</summary>
            public Guid[] RhinoObjectIds { get; set; } = Array.Empty<Guid>();
            public void Validate()
            {
                if (InstanceId == Guid.Empty) throw new ArgumentException("InstanceId is required.");
                if (PortIndex < 0) throw new ArgumentException("PortIndex cannot be negative.");
                if (RhinoObjectIds == null || RhinoObjectIds.Contains(Guid.Empty))
                    throw new ArgumentException("RhinoObjectIds must contain non-empty object IDs.");
            }
        }
        public sealed class Result
        {
            public int WrittenCount { get; set; }
            public string TypeName { get; set; } = "";
        }
        protected override void Register() =>
            Add<Parameters, Result>("gh_set_parameter_references", "1.0.0", OperationMutability.Mutating, SetReferences);

        static Result SetReferences(GhOperationContext context, Parameters parameters)
        {
            var item = context.Require(parameters.InstanceId);
            IGH_Param input = item as IGH_Param;
            if (item is IGH_Component component)
            {
                int index = parameters.PortIndex ?? 0;
                if (index >= component.Params.Input.Count) throw new ArgumentException("PortIndex is outside the component's inputs.");
                input = component.Params.Input[index];
            }
            if (input == null || input.Kind == GH_ParamKind.output)
                throw new ArgumentException("The target must be an input or standalone persistent geometry parameter.");
            if (input.SourceCount != 0)
                throw new OperationRefusalException("parameter_has_source", "The input has wired sources; disconnect them before assigning references.");
            var target = ReferenceTarget.For(input);
            if (target == null) throw new ArgumentException("This parameter does not support persistent Rhino geometry references.");
            int count = GhParameterReferencePolicy.Apply(input.SourceCount != 0, parameters.RhinoObjectIds,
                id => context.RhinoDocument.Objects.FindId(id) != null,
                () =>
                {
                    // Materialize and validate the entire batch before touching persistent data.
                    var references = parameters.RhinoObjectIds.Select(id => target.Create(id, context.RhinoDocument)).ToArray();
                    context.ThrowIfCancelled();
                    target.Write(references);
                    context.Document.ValueTable.SetValue(Pipeline.GhReferenceMonitor.Marker + input.InstanceGuid, true);
                    Pipeline.GhReferenceMonitor.Bind(context.Document, context.RhinoDocument);
                    context.Document.IsModified = true;
                },
                () => GhTargetGenerations.Advance(context.Document.DocumentID),
                () => GhDocumentActivation.EnableForSolving(context.Document),
                () => context.Document.NewSolution(false));
            return new Result { WrittenCount = count, TypeName = input.TypeName };
        }

        /// <summary>Typed adapters preserve reference IDs; no casts that could internalize geometry.</summary>
        internal sealed class ReferenceTarget
        {
            public Func<Guid, RhinoDoc, IGH_GeometricGoo> Create;
            public Action<IGH_GeometricGoo[]> Write;
            public Func<IEnumerable<IGH_GeometricGoo>> Read;

            public static ReferenceTarget For(IGH_Param parameter)
            {
                if (parameter is GH_PersistentParam<GH_Curve> curves) return Typed(curves, () => new GH_Curve());
                if (parameter is GH_PersistentParam<GH_Point> points) return Typed(points, () => new GH_Point());
                if (parameter is GH_PersistentParam<GH_Brep> breps) return Typed(breps, () => new GH_Brep());
                if (parameter is GH_PersistentParam<GH_Surface> surfaces) return Typed(surfaces, () => new GH_Surface());
                if (parameter is GH_PersistentParam<GH_Mesh> meshes) return Typed(meshes, () => new GH_Mesh());
                return null;
            }
            static ReferenceTarget Typed<T>(GH_PersistentParam<T> parameter, Func<T> create) where T : class, IGH_GeometricGoo
            {
                return new ReferenceTarget
                {
                    Create = (id, document) =>
                    {
                        T reference = create();
                        reference.ReferenceID = id;
                        if (!reference.LoadGeometry(document))
                            throw new OperationRefusalException("reference_type_mismatch", $"Object {id} cannot be referenced as {parameter.TypeName}.");
                        return reference;
                    },
                    Write = values => parameter.SetPersistentData(values.Cast<T>()),
                    Read = () => parameter.PersistentData.AllData(true).Cast<IGH_GeometricGoo>(),
                };
            }
        }
    }
}
