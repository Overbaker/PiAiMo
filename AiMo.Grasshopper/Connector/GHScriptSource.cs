// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Grasshopper;
using GH_IO.Serialization;
using System;
using System.Linq;
using System.Text;

namespace AiMo.Grasshopper.Connector
{
    class GHScriptSource
    {
        public const double IOVersion = 0.1;
        public string[] Usings { get; set; } = Array.Empty<string>();
        public string[] Mains { get; set; } = Array.Empty<string>();
        public string[] OtherFuncs { get; set; } = Array.Empty<string>();
        public string[] OtherClass { get; set; } = Array.Empty<string>();
        public string[] ExternalAssembliesPaths { get; set; } = Array.Empty<string>();
        public GhParameterDescriptor[] ParamInfos { get; set; } = Array.Empty<GhParameterDescriptor>();
        public string DisplayLabel { get; set; } = "";
        public bool HasPublicCustomizedClasses { get; } = false;
        public bool NotEmpty => Usings.Length > 0 || Mains.Length > 0 || OtherFuncs.Length > 0 || OtherClass.Length > 0;
        public GHScriptSource()
        {

        }

        public string AllCode()
        {
            string[] parts = CSharpGHTemplateEN.Split(
    separator,
    StringSplitOptions.RemoveEmptyEntries
    );
            string beforeMain = FixNewlines(parts[0]);
            string beforeFunc = FixNewlines(parts[1]);
            string beforeClass = FixNewlines(parts[2]);
            StringBuilder stringBuilder = new StringBuilder();
            stringBuilder.AppendLine(string.Join(Environment.NewLine, Usings));
            stringBuilder.AppendLine(beforeMain);
            stringBuilder.AppendLine(string.Join(Environment.NewLine, Mains));
            stringBuilder.AppendLine(beforeFunc);
            stringBuilder.AppendLine(string.Join(Environment.NewLine, OtherFuncs));
            stringBuilder.AppendLine(beforeClass);
            stringBuilder.AppendLine(string.Join(Environment.NewLine, OtherClass));
            return stringBuilder.ToString();
        }

        public GHScriptSource(string[] usings, string[] mains, string[] otherFuncs, string[] otherClass, string[] externalReferences, GhParameterDescriptor[] paramInfos, bool hasPublicCustomizedClasses, string displayLabel = "")
        {
            Usings = usings;
            Mains = mains;
            OtherFuncs = otherFuncs;
            OtherClass = otherClass;
            ExternalAssembliesPaths = externalReferences;
            ParamInfos = paramInfos;
            DisplayLabel = displayLabel;
            HasPublicCustomizedClasses = hasPublicCustomizedClasses;
        }

        public void Write(GH_IWriter writer)
        {
            writer.SetInt32("UsingsCount", Usings.Length);
            for (int i = 0; i < Usings.Length; i++)
            {
                writer.SetString("Usings", i, Usings[i]);
            }

            writer.SetInt32("MainsCount", Mains.Length);
            for (int i = 0; i < Mains.Length; i++)
            {
                writer.SetString("Mains", i, Mains[i]);
            }

            writer.SetInt32("OtherFuncsCount", OtherFuncs.Length);
            for (int i = 0; i < OtherFuncs.Length; i++)
            {
                writer.SetString("OtherFuncs", i, OtherFuncs[i]);
            }

            writer.SetInt32("OtherClassCount", OtherClass.Length);
            for (int i = 0; i < OtherClass.Length; i++)
            {
                writer.SetString("OtherClass", i, OtherClass[i]);
            }

            writer.SetInt32("ExternalAssembliesPathsCount", ExternalAssembliesPaths.Length);
            for (int i = 0; i < ExternalAssembliesPaths.Length; i++)
            {
                writer.SetString("ExternalAssembliesPaths", i, ExternalAssembliesPaths[i]);
            }

            string[] paramInfos = EncodeParameters(ParamInfos);
            writer.SetInt32("ParamInfosCount", paramInfos.Length);
            for (int i = 0; i < paramInfos.Length; i++)
            {
                writer.SetString("ParamInfos", i, paramInfos[i]);
            }

            writer.SetString("DisplayLabel", DisplayLabel ?? "");

        }
        public void Read(GH_IReader reader)
        {
            int usingCount = reader.GetInt32("UsingsCount");
            Usings = new string[usingCount];
            for (int i = 0; i < usingCount; i++)
            {
                Usings[i] = reader.GetString("Usings", i);
            }

            int mainsCount = reader.GetInt32("MainsCount");
            Mains = new string[mainsCount];
            for (int i = 0; i < mainsCount; i++)
            {
                Mains[i] = reader.GetString("Mains", i);
            }

            int otherFuncsCount = reader.GetInt32("OtherFuncsCount");
            OtherFuncs = new string[otherFuncsCount];
            for (int i = 0; i < otherFuncsCount; i++)
            {
                OtherFuncs[i] = reader.GetString("OtherFuncs", i);
            }

            int otherClassCount = reader.GetInt32("OtherClassCount");
            OtherClass = new string[otherClassCount];
            for (int i = 0; i < otherClassCount; i++)
            {
                OtherClass[i] = reader.GetString("OtherClass", i);
            }

            int paramInfosCount = reader.GetInt32("ParamInfosCount");
            string[] paramInfos = new string[paramInfosCount];
            for (int i = 0; i < paramInfosCount; i++)
            {
                paramInfos[i] = reader.GetString("ParamInfos", i);
            }
            ParamInfos = DecodeParameters(paramInfos);
            try
            {
                DisplayLabel = reader.GetString("DisplayLabel");
            }
            catch
            {
                DisplayLabel = "";
            }
            int externalAssempliesCount = 0;

            if (reader.TryGetInt32("ExternalAssembliesPathsCount", ref externalAssempliesCount))
            {
                string[] externalAssemplies = new string[externalAssempliesCount];
                for (int i = 0; i < externalAssempliesCount; i++)
                {
                    externalAssemplies[i] = reader.GetString("ExternalAssembliesPaths", i);
                }
                ExternalAssembliesPaths = externalAssemplies;
            }
        }


        // GH 文档(.gh)里已存档的参数用这套行编码。**格式不可改** —— 改了既有存档读不出参数。
        // 与之相对,进程间的 .GHScriptSource 缓存已迁到 GhScriptPackageIO 的 JSON(design.md 批准,下次运行重生成);
        // 此编码只服务 GH_IWriter/GH_IReader 持久化,故留在本类内而非污染 ControlContracts。
        const string ParamFieldSeparator = "[5-4D9A-AB77-AA7EDD]";

        static string[] EncodeParameters(GhParameterDescriptor[] parameters)
        {
            return parameters
                .Select(x => string.Join(ParamFieldSeparator,
                    x.Index.ToString(), x.MethodName, x.ParamName, x.TypeName))
                .ToArray();
        }

        static GhParameterDescriptor[] DecodeParameters(string[] encoded)
        {
            return encoded.Select(line =>
            {
                string[] parts = line.Split(new[] { ParamFieldSeparator }, StringSplitOptions.None);
                if (parts.Length != 4)
                {
                    throw new ArgumentException("Invalid GH parameter descriptor format");
                }
                return new GhParameterDescriptor(int.Parse(parts[0]), parts[1], parts[2], parts[3]);
            }).ToArray();
        }

        static readonly string CSharpGHTemplateEN =
@"//This class is running as a grasshopper component 
public class Script_Instance : GHCSharpScriptInstance
{
    //Click [Run] will expire this component and recalculate
    public override void SolveInstance()
    {
//{661C96CD-DE31}
    }//Additional codes of other methods
//{04BE4B3A-3ED4}
}//Additional codes of other class
//{5EFBB44A-673A}
";
        static readonly string[] separator = new string[]
        {
            //public class Script_Instance : CSharpScriptInstance{
            //public override void Main(){
            "//{661C96CD-DE31}",//main
            //}
            "//{04BE4B3A-3ED4}",//funcAddition
            //}
            "//{5EFBB44A-673A}",//classAddition
        };
        static string FixNewlines(string text)
        {
            if (text.Contains('\r') || text.Contains('\n'))
            {
                text = text.Replace("\r\n", "\r");
                text = text.Replace('\n', '\r');
                text = text.Replace("\r", Environment.NewLine);
            }
            return text;
        }
    }
}
