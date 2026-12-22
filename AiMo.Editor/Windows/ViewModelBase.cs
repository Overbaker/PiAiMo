// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 视图模型（ViewModelBase）
// 评价: 结构清晰，绑定友好
// 建议: 可补充异常提示与状态更新
using System.ComponentModel;
using System.Linq.Expressions;

namespace AiMo.Editor.Windows
{
    /// <summary>
    /// 视图模型基类
    /// 实现了INotifyPropertyChanged接口，支持属性变更通知
    /// </summary>
    class ViewModelBase : INotifyPropertyChanged
    {
        /// <summary>
        /// 属性改变事件
        /// </summary>
        public event PropertyChangedEventHandler? PropertyChanged;

        /// <summary>
        /// 通知属性已更改（使用表达式树）
        /// 示例：this.RaisePropertyChanged(() => this.IsSelected);
        /// </summary>
        /// <typeparam name="TProperty">属性类型</typeparam>
        /// <param name="property">属性表达式</param>
        public void RaisePropertyChanged<TProperty>(Expression<Func<TProperty>> property)
        {
            var lambda = (LambdaExpression)property;
            MemberExpression memberExpression;
            if (lambda.Body is UnaryExpression)
            {
                var unaryExpression = (UnaryExpression)lambda.Body;
                memberExpression = (MemberExpression)unaryExpression.Operand;
            }
            else
                memberExpression = (MemberExpression)lambda.Body;

            RaisePropertyChanged(memberExpression.Member.Name);
        }

        /// <summary>
        /// 通知属性已更改（使用属性名）
        /// </summary>
        /// <param name="propertyName">属性名称，为空时通知所有属性</param>
        public void RaisePropertyChanged(string propertyName = "")
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
        }
    }
}
