namespace AiMo.Common.Grasshopper
{
    /// <summary>
    /// GH 脚本组件的一个参数描述(取代旧 GH_ParamSyntaxNodeInfo)。
    /// </summary>
    public sealed class GhParameterDescriptor
    {
        public int Index { get; set; }
        public string MethodName { get; set; } = "";
        public string ParamName { get; set; } = "";
        public string TypeName { get; set; } = "";

        public GhParameterDescriptor()
        {
        }

        public GhParameterDescriptor(int index, string methodName, string paramName, string typeName)
        {
            Index = index;
            MethodName = methodName ?? "";
            ParamName = paramName ?? "";
            TypeName = typeName ?? "";
        }
    }
}
