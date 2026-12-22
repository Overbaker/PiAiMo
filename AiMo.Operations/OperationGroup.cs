// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 一组同 scope 的操作。分组存在的理由只有一个:**scope 只声明一次**。
    /// 全部已注册操作若各自重复一次 scope,写错的那条会安静地变成「该会话永远调不到」——
    /// 而它照样出现在 describe_capabilities 里,看上去一切正常。
    ///
    /// 子类只能 <see cref="Add{TParameters,TResult}"/>,拿不到报告、undo、effects、grounding 的任何入口:
    /// 那些一律由 <see cref="OperationHost{TContext}"/> 统一施加(design §3),不给 handler 自选的余地。
    /// </summary>
    public abstract class OperationGroup<TContext>
    {
        OperationCatalog<TContext>? target;

        protected abstract TargetScopeSelector Scope { get; }

        /// <summary>在这里调 <see cref="Add{TParameters,TResult}"/> 声明本组的操作。</summary>
        protected abstract void Register();

        public void RegisterInto(OperationCatalog<TContext> catalog)
        {
            target = catalog ?? throw new ArgumentNullException(nameof(catalog));
            try
            {
                Register();
            }
            finally
            {
                target = null;
            }
        }

        protected void Add<TParameters, TResult>(
            string name, string version, OperationMutability mutability,
            Func<TContext, TParameters, TResult> handler)
            where TParameters : class, new()
        {
            OperationCatalog<TContext> catalog = target
                ?? throw new InvalidOperationException("Add() is only valid inside Register().");
            catalog.Register(name, version, Scope, mutability, handler);
        }
    }
}
