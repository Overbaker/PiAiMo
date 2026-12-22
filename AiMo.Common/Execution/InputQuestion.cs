namespace AiMo.Common.Execution
{
    /// <summary>一个待答问题。<see cref="Key"/> 是答案的对应键,不是展示文本。</summary>
    public sealed class InputQuestion
    {
        public string Key { get; set; } = "";

        public string Prompt { get; set; } = "";
    }
}
