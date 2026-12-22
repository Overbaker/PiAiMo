// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: XAML 值转换器（CodeActionToGlyphConverter）
// 评价: 转换职责单一
// 建议: 可补充边界值处理
using Microsoft.CodeAnalysis.CodeActions;
using RoslynPad.Roslyn;
using System.Globalization;
using System.Windows.Data;
using System.Windows.Markup;

namespace AiMo.Editor.Windows.Formatting
{
    class CodeActionToGlyphConverter : MarkupExtension, IValueConverter
    {
        public override object ProvideValue(IServiceProvider serviceProvider)
        {
            return this;
        }

        public object? Convert(object value, Type targetType, object parameter, CultureInfo culture)
        {
            return RoslynPad.Roslyn.CodeActions.CodeActionExtensions.GetGlyph((CodeAction)value).ToImageSource();
            //return ((CodeAction)value).GetGlyph().ToImageSource();
        }

        public object ConvertBack(object value, Type targetType, object parameter, CultureInfo culture)
        {
            throw new NotSupportedException();
        }
    }
}
