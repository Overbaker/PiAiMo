namespace AiMo.Common.Abstractions
{
    /// <summary>执行期调试输出。脚本的 <c>Print</c> 经此流式回到调用方管道。</summary>
    public interface IDebugPrinter
    {
        void PrintDebug(string text);
    }
}
