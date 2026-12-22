// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMoCore;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;

public class Script_Instance : GHCSharpScriptInstance
{
    // 一次性连线脚本:接完线后由 apply 的第三步把组件脚本还原回去。
    public override void SolveInstance()
    {
        GH_Document doc = Component.OnPingDocument();
        if (doc == null)
        {
            throw new InvalidOperationException("AiMoGH component is not attached to a Grasshopper document.");
        }

        List<string> messages = new List<string>();
        List<string> failures = new List<string>();
        foreach (WireDefinition definition in WireDefinitions)
        {
            EnsureWire(doc, definition, messages, failures);
        }
        if (messages.Count > 0)
        {
            Print(string.Join(Environment.NewLine, messages));
        }
        // 接不上就是失败。只打印一句 "Missing target port" 然后照样返回 complete,
        // 会让 composer 报 ok=true 而画布上一根线都没接。
        if (failures.Count > 0)
        {
            throw new InvalidOperationException(
                "Wire apply failed:" + Environment.NewLine + string.Join(Environment.NewLine, failures));
        }
        Result = "wire-apply-complete";
    }

    sealed class WireDefinition
    {
        public WireDefinition(string sourceInstanceId, string sourceOutput, string targetInstanceId, string targetInput)
        {
            SourceInstanceId = sourceInstanceId;
            SourceOutput = sourceOutput;
            TargetInstanceId = targetInstanceId;
            TargetInput = targetInput;
        }

        public string SourceInstanceId { get; private set; }
        public string SourceOutput { get; private set; }
        public string TargetInstanceId { get; private set; }
        public string TargetInput { get; private set; }
    }

    static readonly WireDefinition[] WireDefinitions = new WireDefinition[]
    {
{{WIRE_DEFINITIONS}}
    };

    string Resolve(string raw)
    {
        return string.Equals(raw, "self", StringComparison.OrdinalIgnoreCase)
            ? Component.InstanceGuid.ToString()
            : raw;
    }

    static IGH_DocumentObject FindObject(GH_Document doc, string instanceIdText)
    {
        Guid instanceId;
        if (doc == null || !Guid.TryParse(instanceIdText, out instanceId)) return null;
        foreach (IGH_DocumentObject obj in doc.Objects)
        {
            if (obj.InstanceGuid == instanceId) return obj;
        }
        return null;
    }

    static IGH_Param FindPort(IGH_DocumentObject obj, string portName, bool wantOutput)
    {
        if (obj == null || string.IsNullOrEmpty(portName)) return null;
        IGH_Component component = obj as IGH_Component;
        if (component != null)
        {
            IList<IGH_Param> ports = wantOutput ? component.Params.Output : component.Params.Input;
            foreach (IGH_Param port in ports)
            {
                if (Matches(port, portName)) return port;
            }
            return null;
        }
        IGH_Param param = obj as IGH_Param;
        return param != null && Matches(param, portName) ? param : null;
    }

    static bool Matches(IGH_Param port, string portName)
    {
        return string.Equals(port.Name, portName, StringComparison.OrdinalIgnoreCase)
            || string.Equals(port.NickName, portName, StringComparison.OrdinalIgnoreCase);
    }

    static bool HasSource(IGH_Param targetParam, IGH_Param sourceParam)
    {
        foreach (IGH_Param current in targetParam.Sources)
        {
            if (current != null && current.InstanceGuid == sourceParam.InstanceGuid) return true;
        }
        return false;
    }

    void EnsureWire(GH_Document doc, WireDefinition definition, List<string> messages, List<string> failures)
    {
        string sourceId = Resolve(definition.SourceInstanceId);
        string targetId = Resolve(definition.TargetInstanceId);
        string edge = sourceId + ":" + definition.SourceOutput + " -> " + targetId + ":" + definition.TargetInput;

        IGH_DocumentObject sourceObject = FindObject(doc, sourceId);
        if (sourceObject == null) { failures.Add("Missing source object " + sourceId); return; }
        IGH_DocumentObject targetObject = FindObject(doc, targetId);
        if (targetObject == null) { failures.Add("Missing target object " + targetId); return; }

        IGH_Param sourceParam = FindPort(sourceObject, definition.SourceOutput, true);
        if (sourceParam == null) { failures.Add("Missing source port " + definition.SourceOutput + " on " + sourceId); return; }
        IGH_Param targetParam = FindPort(targetObject, definition.TargetInput, false);
        if (targetParam == null) { failures.Add("Missing target port " + definition.TargetInput + " on " + targetId); return; }

        if (HasSource(targetParam, sourceParam))
        {
            messages.Add("Wire already present " + edge);
            return;
        }
        targetParam.AddSource(sourceParam);
        messages.Add("Connected " + edge);
    }
}
