// 文件概述: 脚本动作控制（SyncScriptState）
// 评价: 流程清晰
// 建议: 可增加链路日志
namespace AiMo.Editor.MainActions.ScriptActions
{
    enum SyncScriptState
    {
        None = 1 << 0,
        InSyncWithFormatScripts = 1 << 1,
        InBringBackToEditor = 1 << 2,

        NeedReFormatAfterChanged = 1 << 3,
        InReFormat = 1 << 4,
        NotInit = 1 << 5,

        InCompletion = 1 << 6,
    }
}
