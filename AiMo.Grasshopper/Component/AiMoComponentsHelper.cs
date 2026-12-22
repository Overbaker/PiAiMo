// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Grasshopper.Component
{
    static class AiMoComponentsHelper
    {
        public static Guid AiMoComponentGuid => AiMoComponent.TypeGuid;

        public static AiMoComponent[] GetAiMoComponents(GH_Document document)
        {
            if (document == null)
            {
                return Array.Empty<AiMoComponent>();
            }

            return document.Objects
                .Where(x => (x.Attributes?.IsTopLevel ?? false) && x is AiMoComponent)
                .Cast<AiMoComponent>()
                .ToArray();
        }

        // GetAllSharingCodeAiMoComponentsDlls 已删(2026-09-14)。它的 foreach 体是空的、恒返回空数组,
        // 唯一的调用方 AiMoComponent.OpenAiMoScriptsWindow 取到返回值后直接丢弃 ——
        // 整条调用链没有任何可观察效果。要做「跨电池共享 public class」时重新设计,不要复活这具空壳。

        public static AiMoComponent[] GetAllRecepients(AiMoComponent component)
        {
            List<AiMoComponent> allComponents = new List<AiMoComponent>() { component };
            GetReceipents(component, allComponents);
            return allComponents.ToArray();
        }

        static void GetReceipents(IGH_Component currentComponent, List<AiMoComponent> allComponents)
        {
            foreach (IGH_Param param in currentComponent.Params.Output)
            {
                GetReceipents(param, allComponents);
            }
        }

        static void GetReceipents(IGH_Param currentParam, List<AiMoComponent> allComponents)
        {
            foreach (IGH_Param recipientInputParam in currentParam.Recipients)
            {
                IGH_DocumentObject documentObject = recipientInputParam.Attributes.GetTopLevel.DocObject;
                if (documentObject is AiMoComponent recipientAiMoComponent)
                {
                    allComponents.Add(recipientAiMoComponent);
                    GetReceipents(recipientAiMoComponent, allComponents);
                }
                else if (documentObject is IGH_Component recipientComponent)
                {
                    GetReceipents(recipientComponent, allComponents);
                }
                else if (documentObject is IGH_Param ownerParam)
                {
                    GetReceipents(ownerParam, allComponents);
                }
            }
        }
    }
}
