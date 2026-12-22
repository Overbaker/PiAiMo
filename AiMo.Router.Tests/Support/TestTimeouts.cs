// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Router.Core;

namespace AiMo.Router.Tests.Support;

/// <summary>
/// 测试用的短时限。真机上排空窗口是 30 秒 —— 那是给宿主自己收尾的合理宽限,
/// 但在测试里每条取消路径都真等 30 秒,结果就是这些路径最终一条也不会被跑到。
/// </summary>
public static class TestTimeouts
{
    public static readonly RouterTimeouts Fast =
        new(TimeSpan.FromMilliseconds(300), TimeSpan.FromSeconds(1));
}
