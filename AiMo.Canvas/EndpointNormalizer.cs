using System;

namespace AiMo.Common.Canvas
{
    /// <summary>端点身份在纯核统一归一化，避免在线与归档采集各写一套略有差异的顶层归属规则。</summary>
    public static class EndpointNormalizer
    {
        public static Endpoint Normalize(Guid sourcePortId, string sourcePortName, Guid? topLevelOwnerId)
        {
            Guid owner = topLevelOwnerId == null || topLevelOwnerId.Value == sourcePortId
                ? sourcePortId
                : topLevelOwnerId.Value;

            return new Endpoint
            {
                ObjectId = owner,
                PortName = sourcePortName ?? "",
            };
        }
    }
}
