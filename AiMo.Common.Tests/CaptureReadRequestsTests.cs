// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class CaptureReadRequestsTests
{
    [Fact]
    public void SelectionPageBindsUnderStrictOperationBinding()
    {
        // 2026.10.20.1 on windows-test-host: "Required property 'Offset' not found in JSON. Path 'Page'".
        var page = OperationBinding.Bind<PageRequest>(CaptureReadRequests.SelectionPage());
        Assert.Equal(0, page.Offset);
        Assert.Equal(CaptureReadRequests.SelectionLimit, page.Limit);
        Assert.ThrowsAny<Exception>(() => OperationBinding.Bind<PageRequest>(new JObject { ["Limit"] = 1000 }));
    }
}
