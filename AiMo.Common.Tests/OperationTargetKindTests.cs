// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Xunit;
namespace AiMo.Common.Tests;
public class OperationTargetKindTests
{
    [Fact]
    public void Provider_changes_invalidate_dispatch_fingerprint_without_changing_parameter_schema_identity()
    {
        var descriptor = new OperationDescriptor { Name = "create", Version = "1.1.0", TargetKind = "Rhino", SchemaHash = "schema" };
        string first = OperationSchema.DispatchFingerprint(descriptor);
        descriptor.TargetKind = "Grasshopper";
        Assert.NotEqual(first, OperationSchema.DispatchFingerprint(descriptor));
        Assert.Equal("schema", descriptor.SchemaHash);
    }
}
