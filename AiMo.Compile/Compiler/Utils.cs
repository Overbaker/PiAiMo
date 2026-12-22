// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本编译相关（Utils）
// 评价: 编译流程清晰
// 建议: 可增加缓存与错误汇总
using AiMo.Compile.CodeScripts;
using AiMo.Compile.Localization;
using AiMo.Compile.Mode;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Compile
{
    public static class Utils
    {
        public static bool PreCheck(IEnumerable<string> lines, out string error)
        {
            int i = 0;
            foreach (string line0 in lines)
            {
                i++;
                if (string.IsNullOrWhiteSpace(line0)) continue;
                string line = line0.Trim();
                int index = line.IndexOf("//");
                if (index > -1)
                {
                    line = line[..index];
                }
                if (string.IsNullOrWhiteSpace(line)) continue;

                if (line.Contains("Console.Write("))
                {
                    error = string.Format(Local.Get("Line {0}: Method {1} is not supported. Use {2} instead."), i, "Console.Write()", "Print();");
                    return false;
                }
                if (line.Contains("Console.WriteLine("))
                {
                    error = string.Format(Local.Get("Line {0}: Method {1} is not supported. Use {2} instead."), i, "Console.WriteLine()", "Print();");
                    return false;
                }
                if (line.Contains("Console.Read("))
                {
                    error = string.Format(Local.Get("Line {0}: Method {1} is not supported."), i, "Console.Read()");
                    return false;
                }
                if (line.Contains("Console.ReadKey("))
                {
                    error = string.Format(Local.Get("Line {0}: Method {1} is not supported."), i, "Console.ReadKey()");
                    return false;
                }
                if (line.Contains("Console.ReadLine("))
                {
                    error = string.Format(Local.Get("Line {0}: Method {1} is not supported."), i, "Console.ReadLine()");
                    return false;
                }
            }
            error = "";
            return true;
        }

        public static List<string> FindAllNameSpaces(Assembly asm)
        {
            if (asm is null)
            {
                throw new ArgumentNullException("FindAllNameSpaces" + asm);
            }
            Type[] exportedTypes = asm.GetExportedTypes();
            List<string> list = new List<string>();
            if (exportedTypes == null)
            {
                return list;
            }
            Type[] array = exportedTypes;
            foreach (Type type in array)
            {
                if (type.IsVisible && (type.IsEnum || type.IsClass || type.IsInterface || type.IsValueType))
                {
                    string? namespaceString = type.Namespace;
                    if (namespaceString != null && namespaceString.Length != 0 && !list.Contains(namespaceString))
                    {
                        list.Add(namespaceString);
                    }
                }
            }
            return list;
        }
        public static string FixNewlines(string text)
        {
            if (text.Contains('\r') || text.Contains('\n'))
            {
                text = text.Replace("\r\n", "\r");
                text = text.Replace('\n', '\r');
                text = text.Replace("\r", Environment.NewLine);
            }
            return text;
        }
        public static string[] Split(string ss)
        {
            return ss.Split(new string[] { Environment.NewLine }, StringSplitOptions.RemoveEmptyEntries);
        }

        public static string ComputeScriptHash(ScriptSource source)
        {
            if (source == null || source.IsEmpty)
            {
                return "";
            }

            StringBuilder stringBuilder = new StringBuilder();
            source.ComputeRunningHashCode(stringBuilder);
            //File.WriteAllText(Path.Combine(@"C:\Users\user\Downloads",$"{DateTime.Now:HHmmss}_test.txt"), stringBuilder.ToString());
            return CalculateStringMD5(stringBuilder.ToString());
            //MemoryStream memoryStream = new MemoryStream();
            //BinaryWriter binaryWriter = new BinaryWriter(memoryStream);
            //source.ComputeRunningHashCode(binaryWriter);
            //checked
            //{
            //    Guid result = ToSHA_Hash(memoryStream);
            //    binaryWriter.Close();
            //    memoryStream.Dispose();
            //    return result;
            //}
        }
        public static string CalculateStringMD5(string input)
        {
            byte[] inputBytes = Encoding.UTF8.GetBytes(input);
            byte[] hashBytes = MD5.HashData(inputBytes);
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < hashBytes.Length; i++)
            {
                sb.Append(hashBytes[i].ToString("x2"));
            }

            return sb.ToString();
        }

        //static Guid ToSHA_Hash(Stream data)
        //{
        //    SHA1 sHA = SHA1.Create();
        //    long position = data.Position;
        //    data.Position = 0L;
        //    byte[] array = sHA.ComputeHash(data);
        //    data.Position = position;
        //    if (array.Length != 16)
        //    {
        //        Array.Resize(ref array, 16);
        //    }
        //    return new Guid(array);
        //}
    }
}
