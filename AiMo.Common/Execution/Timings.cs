using System;

namespace AiMo.Common.Execution
{
    /// <summary>执行各阶段时间戳与耗时(可选)。</summary>
    public sealed class Timings
    {
        public DateTimeOffset? QueuedUtc { get; set; }
        public DateTimeOffset? StartedUtc { get; set; }
        public DateTimeOffset? FinishedUtc { get; set; }
        public double? CompileMs { get; set; }
        public double? RunMs { get; set; }
    }
}
