using System;

namespace AiMo.Common.Operations
{
    /// <summary>An explicit native-operation refusal with a stable, caller-visible code.</summary>
    public sealed class OperationRefusalException : InvalidOperationException
    {
        public OperationRefusalException(string code, string message) : base(message) => Code = code;
        public string Code { get; }
    }
}
