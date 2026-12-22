using System;

namespace AiMo.Common.Localization
{
    public enum InterfaceLanguage { Chinese, English }

    public static class InterfaceLanguageResolver
    {
        public static InterfaceLanguage Resolve(string? saved, string? uiCultureName)
        {
            if (saved == "zh") return InterfaceLanguage.Chinese;
            if (saved == "en") return InterfaceLanguage.English;
            return uiCultureName != null && uiCultureName.StartsWith("zh", StringComparison.OrdinalIgnoreCase)
                ? InterfaceLanguage.Chinese : InterfaceLanguage.English;
        }
    }
}
