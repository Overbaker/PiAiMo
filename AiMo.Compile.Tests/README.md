# AiMo.Compile.Tests

> `net8.0` · **64 用例**（2026-08-19 实测全绿）

覆盖编译栈与管道客户端。

| 测试 | 覆盖 |
|---|---|
| `CompilationCacheTests` / `CompilationCacheKeyTests`（在 `CompilationContextTests` 内） | 缓存键把源码内容与**引用文件内容身份**都算进去 |
| `CompilerSingleFlightTests` | 同一缓存键的并发编译只真正编译一次 |
| `CompilationArtifactStoreTests` | 产物 lease、隔离而非直删 |
| `SkillCompilationServiceTests` / `SkillCompilationReferencesTests` | skill 侧编译入口与引用解析 |
| `AtomicJsonFileTests` | 原子写，不留半截 JSON |
| `ExceptionToErrorCodeMapperTests` | 异常 → 稳定错误码 |
| `ControlSessionHandleTests` | 控制会话句柄生命周期 |
| `SkillCodeParserTests` / `ScriptSourceLanguageTests` | 源码解析与语言判定 |
| `ComponentDisplayLabelHelperTests` | `AiMoBridge` 的显示名算法（它没有自己的测试工程） |

## 跑

```bash
dotnet test AiMo.Compile.Tests/AiMo.Compile.Tests.csproj
```
