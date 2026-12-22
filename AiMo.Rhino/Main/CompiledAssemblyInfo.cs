// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 编译 DLL 加载与 Script_Instance 创建封装。
// 评价: 外部依赖加载与错误信息收集较完整。
// 建议: 可考虑缓存已加载程序集，减少重复加载开销。
using AiMoCore;
using System;
using System.Reflection;

namespace AiMo.Rhino.Main
{
    class CompiledAssemblyInfo : IDisposable
    {
        public string Path { get; }
        public CSharpScriptInstance ScriptInstance { get; }
        CompiledAssemblyInfo(string path, CSharpScriptInstance instance)
        {
            Path = path;
            ScriptInstance = instance;
        }
        public void Dispose()
        {
            ScriptInstance.Dispose();
        }
        public static bool TryGetCompiledAssemblyInfo(string assemblyPath, string[] externalAssemblies, out CompiledAssemblyInfo result, out string error)
        {
            error = "";
            result = null;
            // 加载主dll之前，先加载附属的dll
            //bool loadExternalSuccess = true;
            // 先加载外部依赖，避免主 DLL 创建实例失败
            foreach (string externalAssembly in externalAssemblies)
            {
try
                {
                    Assembly.LoadFrom(externalAssembly);
                }
                catch (Exception ex)
                {
                    error += $"Cannot load external assemly\r\n   {externalAssembly}\r\n   {ex.Message}\r\n   {ex.StackTrace}\r\n"; ;
                    //loadExternalSuccess = false;
                }
            }

            Assembly assembly;
try
            {
                assembly = Assembly.LoadFrom(assemblyPath);
            }
            catch (Exception ex)
            {
                error += $"Exception: \r\n   {ex.Message}\r\n   {ex.StackTrace}"; ;
                return false;
            }
            try
            {
                object objectValue = assembly.CreateInstance("Script_Instance");

                if (objectValue is CSharpScriptInstance instance)
                {
                    result = new CompiledAssemblyInfo(assemblyPath, instance);
                    return true;
                }
                else
                {
                    error += "Type Script_Instance could not be found in assembly";
                    return false;
                }

                //Type type = assembly.GetType("Script_Instance");
                //if (type == null)
                //{
                //    error += "Type Script_Instance could not be found in assembly";
                //    return false;
                //}
                //object objectValue = RuntimeHelpers.GetObjectValue(Activator.CreateInstance(type));
                //if (objectValue == null)
                //{
                //    error += "Cannot convert Instance type to CSharpScriptInstance";
                //    return false;
                //}
                //result = new CompiledAssemblyInfo(assemblyPath, (CSharpScriptInstance)objectValue);
                //return true;
            }
            catch (Exception ex)
            {
                error += $"Exception: Cannot get type CSharpScriptInstance\r\n   {ex.Message}\r\n   {ex.StackTrace}";
                return false;
            }
        }
    }
}



