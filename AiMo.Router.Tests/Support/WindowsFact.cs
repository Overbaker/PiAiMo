// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router.Tests.Support;

/// <summary>
/// 只在 Windows 上运行的用例;别处**报 Skipped**,不是悄悄通过(task 7.5)。
///
/// 存在的理由是一个真实的假绿:重放门里写着
/// <c>if (!OperatingSystem.IsWindows()) { …WriteLine…; return; }</c> ——
/// 基线一入仓,Linux 上跑整套测试时 xUnit 把这条**记成通过**,门是绿的而一次重放都没发生。
///
/// 7.1 当时的推理停在「<c>[Fact(Skip=)]</c> 是静态的、分不了平台」,**少想了一步**:
/// 静态的是那个**特性用法**,不是 <see cref="FactAttribute.Skip"/> 这个属性本身 ——
/// 子类在构造函数里按平台设它,就是发现期跳过,runner 实打实报 `Skipped: N`。零新依赖。
///
/// **不要拿它去掩盖"缺基线"**:那一条必须判红(用例体内的 `Assert.True(File.Exists(...))`),
/// 否则这道门会再次变回"绿着但什么都没做"。
/// </summary>
public sealed class WindowsFactAttribute : FactAttribute
{
    public WindowsFactAttribute()
    {
        if (!OperatingSystem.IsWindows())
        {
            Skip = "Replay drives real Rhino/Grasshopper hosts over named pipes; Windows only.";
        }
    }
}
