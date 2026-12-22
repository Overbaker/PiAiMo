# AiMo.Router.Dispatch

> `net8.0` · 类库 · 单文件工程 · 依赖 `Contracts` + `Core`

第一跳帧 ↔ `IAiMoRouter` 调用之间**唯一的一份**翻译层。

## 为什么单独一个工程

**它不含任何管道代码。** 动词路由、约束校验、错误码映射 —— 这三样最容易长歪、又最难在真机上
复现的部分，因此可以在完全没有宿主的机器上被真正测到。把它压回 `NamedPipes` 里，
这些测试就得起管道服务端才能跑。

## 唯一性由守卫钉死

`AiMo.Router.Tests/RouterGuardTests` 断言帧翻译只能有一份实现，承载工程（当前是
`AiMo.Router.NamedPipes`）必须**经由**本工程拿翻译，不得自己解析动词。
将来若再加一种第一跳承载，它复用的就是这一份。

## 行为要点

- 畸形帧（连 `RequestId` 都读不出）以**空 RequestId** 回一个 `Error` 帧，不抛不断链。
- `compose` 在这里被分流到 `AiMo.Router.Core/Composer`，**不进执行时序**。
- 时钟经构造器注入（`Func<DateTimeOffset>`），deadline 相关行为可确定性测试。
