// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Hosting;
using System;

namespace AiMo.Rhino.Operations
{
    /// <summary>Reports loaded assembly identities; never loads plugins or changes the document.</summary>
    sealed class RuntimeEnvironmentOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;
        public sealed class NoParameters { }
        public sealed class Result
        {
            public string Runtime { get; set; } = "rhino";
            public string RuntimeVersion { get; set; } = "";
            public bool Complete { get; set; }
            public LoadedAssemblyIdentity[] Assemblies { get; set; } = Array.Empty<LoadedAssemblyIdentity>();
        }
        protected override void Register()
        {
            // 1.1.0 adds each assembly's module version id, so a rebuild with an unchanged version is visible.
            Add<NoParameters, Result>("observe_runtime_environment", "1.1.0", OperationMutability.ReadOnly,
                (context, _) =>
                {
                    context.ThrowIfCancelled();
                    var assemblies = LoadedAssemblySnapshot.Capture(AppDomain.CurrentDomain.GetAssemblies());
                    return new Result { RuntimeVersion = global::Rhino.RhinoApp.Version.ToString(), Complete = assemblies.Complete, Assemblies = assemblies.Assemblies };
                });
        }
    }
}
