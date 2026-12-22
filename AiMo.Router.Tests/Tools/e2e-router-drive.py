#!/usr/bin/env python3
"""Drive the real router against a live Rhino (block I: 9.1 / 9.5 / 9.6 / 9.8).

Windows only, with Rhino running and `AiMo.Router.exe` already listening:

    python e2e-router-drive.py --exe <AiMoWindows.exe>

Everything goes through `aimo_router_client.py`, so a run of this file also exercises
the delivered reference client rather than a second, privately-correct copy of it.
"""

from __future__ import annotations

import argparse
import json
import re
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "skills" / "aimo" / "scripts"))  # 仓库根 / skills/…
import aimo_router_client as rc  # noqa: E402

FAST = """using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("fast");
        return true;
    }
}
"""

SLOW = """using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        System.Threading.Thread.Sleep(15000);
        Print("slow");
        return true;
    }
}
"""

# 睡得比排空窗口(30 s)还久 —— 用来逼出「宿主收不了尾,由 router 自己收」那条分支。
UNSTOPPABLE = SLOW.replace("Sleep(15000)", "Sleep(50000)")

# GH lane 的脚本**必须**用 GH 自己的基类与 API:`GHCSharpScriptInstance` / `SetItem` 只存在于
# AiMo.Grasshopper 的引用集里。这不只是"写个 GH 脚本",它同时是 9.4 那条并发断言的证据 ——
# 两条 lane 若共用了同一份编译上下文,这段就会以 CS0246 编译失败(真机上见过这个形态)。
GH_FAST = """using AiMoCore;
using Rhino.Geometry;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        SetItem<int>("Count", 7);
        Result = true;
    }
}
"""

GH_SLOW = GH_FAST.replace('SetItem<int>("Count", 7);',
                          'System.Threading.Thread.Sleep(8000);\n        SetItem<int>("Count", 7);')

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)


VERSION_SHAPE = re.compile(r"^\d+(\.\d+){1,3}(?:[-+][0-9A-Za-z.\-+]+)?$")

# 每一个建会话的请求都必须带非空 AgentId —— router 在建会话**之前**就拒绝空的,
# 因为没有 agent 身份的会话绑不了、它的 handle 也永远 resume 不了。
# 包一层而不是在 11 个调用点各写一遍:漏掉任何一个都会让那条用例以 InvalidRequest 早退,
# 而它报的错跟被测的东西毫无关系。
AGENT = "e2e-router-drive"


def code_run(*args, **kwargs) -> dict:
    kwargs.setdefault("agent_id", AGENT)
    return rc.code_run(*args, **kwargs)


def operation_run(name: str, version: str = "1.0.0", params: dict | None = None,
                  target_kind: str = "Rhino", document_id: str | None = None) -> dict:
    target: dict = {"kind": target_kind}
    if document_id:
        # 字段名按 kind 分族。Rhino 请求填 documentId 会被 router 判 InvalidRequest ——
        # 那个字段选的是 GH 画布,不是 Rhino 文档(缺陷 11.2 收紧后由 SelectorMatchesKind 挡住)。
        target["documentId" if target_kind == "Grasshopper" else "rhinoDocumentId"] = document_id
    return {
        "schemaVersion": "aimo.skill-run/v2",
        "runId": str(uuid.uuid4()),
        "kind": "Operation",
        "operationName": name,
        "operationVersion": version,
        "parameters": params or {},
        "agentId": AGENT,
        "target": target,
        "deadlineUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 60)),
    }


def run_9_1(client: rc.RouterClient) -> None:
    status = client.status()
    version = rc.field(status, "version") or ""
    check("9.1 status: Listening", rc.field(status, "state") == "Listening", json.dumps(status))
    # 必须是**良构的版本号**,不能只是"以数字开头且没有冒号" ——
    # 后者会放过 `1broken-build` 这种,而这条断言存在的理由正是挡住一段时钟残片混进去。
    check("9.1 status: version well-formed",
          bool(VERSION_SHAPE.match(version)), f"Version={version!r}")

    run = code_run(FAST)
    report = client.execute(run)
    check("9.1 code lane succeeded", rc.field(report, "success") is True,
          f"status={rc.field(report,'status')} prints={rc.field(report,'prints')}")
    check("9.1 RunId is end-to-end", rc.field(report, "runId") == run["runId"])

    # **operation lane 也是 9.1 的一半。** 只跑 code lane 而把这条用例叫做 9.1,
    # 等于宣称验过了 operation 转发,而它可以整个坏掉且全部断言仍然绿。
    op = client.execute(operation_run("describe_capabilities"))
    payload = rc.field(op, "payload")
    operations = rc.field(payload, "operations") if payload else None
    check("9.1 operation lane succeeded", rc.field(op, "success") is True,
          f"status={rc.field(op,'status')} error={rc.field(op,'errorCode')}")
    check("9.1 operation lane returns a typed payload",
          isinstance(operations, list) and len(operations) > 0,
          f"operations={len(operations) if isinstance(operations, list) else operations!r}")


def run_9_2(client: rc.RouterClient) -> None:
    """参考客户端 → Router → GH,与 9.1 同构:code lane 与 operation lane 各一次。

    与 Rhino 那半的区别不只是换个 target:GH 的目标是**画布上的一个组件**,
    所以断言要落到 `TargetInfo.DocumentId` / `InstanceId` 上 —— 只看 `success`
    会放过"跑成功了但落在别处"这一整类问题,而那正是 GH lane 最容易出错的地方。
    """
    run = code_run(GH_FAST, target_kind="Grasshopper")
    report = client.execute(run)
    check("9.2 GH code lane succeeded", rc.field(report, "success") is True,
          f"status={rc.field(report,'status')} error={rc.field(report,'errorCode')}")
    check("9.2 RunId is end-to-end", rc.field(report, "runId") == run["runId"])

    target = rc.field(report, "targetInfo")
    document = rc.field(target, "documentId") if target else None
    instance = rc.field(target, "instanceId") if target else None
    empty = "00000000-0000-0000-0000-000000000000"
    check("9.2 report names the GH component it ran on",
          bool(document) and document != empty and bool(instance) and instance != empty,
          f"documentId={document} instanceId={instance}")

    # operation lane 同样要走 GH 目标。拿 Rhino 目标去问 GH 操作只会得到 OperationNotFound,
    # 那证明不了 router 会把 GH 信封转给 GH。
    #
    # **显式指名文档,不靠"画布上只有一块"**:两条 lane 的消歧策略并不一致 ——
    # code lane 经 `GrasshopperTargetSelector` 在多文档时会退到"唯一活动文档",
    # 而 operation lane 经 `SessionHost.ResolveDocument` 是 fail-closed(≠1 块即
    # `TargetDocumentNotFound`)。真机上开着两块画布时这条就会红,而被测的东西完全正常。
    # 用上一步 code lane 报回来的 DocumentId,这条断言便只取决于 router 转发得对不对。
    op = client.execute(operation_run("gh_get_document_info", target_kind="Grasshopper",
                                      document_id=document))
    payload = rc.field(op, "payload")
    check("9.2 GH operation lane succeeded", rc.field(op, "success") is True,
          f"status={rc.field(op,'status')} error={rc.field(op,'errorCode')}")
    check("9.2 GH operation returns a typed payload",
          payload is not None and rc.field(payload, "documentId") is not None,
          f"payload={json.dumps(payload, ensure_ascii=False) if payload else None}")


def run_9_4(client: rc.RouterClient) -> None:
    """并发正确性:一个 Rhino run 与一个 GH run 同时在飞,各自落在自己的宿主上。

    **两条都编译成功本身就是断言的主体。** `CSharpScriptInstance` 只在 Rhino 的引用集里、
    `GHCSharpScriptInstance` 只在 GH 的引用集里 —— 块 B 之前编译上下文是进程级可变静态,
    并发请求会互相覆盖对方的宿主引用集,症状恰恰是其中一条 CS0246。
    所以这里不额外去读引用集:让两条真的同时跑,一条串味另一条就编不过。
    """
    box: dict[str, dict] = {}

    def fire(key: str, run: dict) -> None:
        try:
            box[key] = client.execute(run)
        except Exception as error:
            box[key] = {"error": f"{type(error).__name__}: {error}"}

    # GH 那条故意慢一点,保证 Rhino 那条提交时它确实还在飞 —— 否则这只是两次串行调用。
    rhino_run = code_run(SLOW, timeout_seconds=180)
    gh_run = code_run(GH_SLOW, target_kind="Grasshopper", timeout_seconds=180)

    threads = [threading.Thread(target=fire, args=("gh", gh_run)),
               threading.Thread(target=fire, args=("rhino", rhino_run))]
    threads[0].start()
    time.sleep(1.0)          # 让 GH 那条先进入执行,两者的重叠才是真的
    threads[1].start()
    for thread in threads:
        thread.join()

    rhino_report, gh_report = box.get("rhino"), box.get("gh")
    check("9.4 Rhino run succeeded while a GH run was in flight",
          rc.field(rhino_report, "success") is True,
          f"status={rc.field(rhino_report,'status')} error={rc.field(rhino_report,'errorCode')}"
          f" diagnostics={rc.field(rhino_report,'compileDiagnostics')}")
    check("9.4 GH run succeeded while a Rhino run was in flight",
          rc.field(gh_report, "success") is True,
          f"status={rc.field(gh_report,'status')} error={rc.field(gh_report,'errorCode')}"
          f" diagnostics={rc.field(gh_report,'compileDiagnostics')}")

    # 各自的目标必须是自己那个宿主的,不能串。
    empty = "00000000-0000-0000-0000-000000000000"
    rhino_target = rc.field(rhino_report, "targetInfo")
    gh_target = rc.field(gh_report, "targetInfo")
    check("9.4 Rhino run targeted a Rhino document, not a GH component",
          bool(rc.field(rhino_target, "rhinoDocumentId"))
          and (rc.field(rhino_target, "instanceId") or empty) == empty,
          f"target={json.dumps(rhino_target, ensure_ascii=False)}")
    check("9.4 GH run targeted a GH component",
          bool(rc.field(gh_target, "instanceId")) and rc.field(gh_target, "instanceId") != empty,
          f"target={json.dumps(gh_target, ensure_ascii=False)}")
    check("9.4 the two runs kept their own RunId",
          rc.field(rhino_report, "runId") == rhino_run["runId"]
          and rc.field(gh_report, "runId") == gh_run["runId"])


def run_9_8(client: rc.RouterClient) -> None:
    """断连不取消已受理的 run;重连后 GetRun 取回终态。"""
    run = code_run(SLOW, timeout_seconds=120)
    run_id = run["runId"]

    # 只发不读,然后**关掉连接** —— 这正是"客户端走了"。
    frame = {"v": rc.VERSION, "requestId": str(uuid.uuid4()), "runId": str(uuid.UUID(int=0)),
             "verb": rc.EXECUTE, "execute": {"run": run}}
    pipe = open(client.path, "r+b", buffering=0)
    rc._write_frame(pipe, json.dumps(frame).encode("utf-8"))
    pipe.close()

    time.sleep(3)
    mid = client.get_run(run_id)
    check("9.8 run survives the client disconnect",
          rc.field(mid, "state") == "Running", f"state={rc.field(mid,'state')}")

    deadline = time.time() + 90
    final = None
    while time.time() < deadline:
        time.sleep(2)
        final = client.get_run(run_id)
        if rc.field(final, "state") == "Terminal":
            break
    report = rc.field(final, "report")
    check("9.8 GetRun retrieves the terminal after reconnect",
          rc.field(final, "state") == "Terminal" and rc.field(report, "success") is True,
          f"state={rc.field(final,'state')} status={rc.field(report,'status')}")


def cancel_after(client: rc.RouterClient, code: str, wait_seconds: float) -> tuple[str, dict | None]:
    run = code_run(code, timeout_seconds=180)
    run_id = run["runId"]
    box: dict = {}

    def submit() -> None:
        try:
            box["report"] = client.execute(run)
        except rc.RouterError as error:
            box["error"] = f"{error.code}: {error.detail}"

    worker = threading.Thread(target=submit, daemon=True)
    worker.start()
    time.sleep(wait_seconds)

    # **先确认它真的在跑,再取消。** 不确认的话,一个"脚本瞬间跑完"的回归会让 CancelRun
    # 打在一个已终态的 run 上,而两条断言照样通过 —— 取消传播根本没被验到。
    state = rc.field(client.get_run(run_id), "state")
    accepted = client.cancel_run(run_id)
    worker.join(timeout=180)
    return state, accepted, box.get("report") if "report" in box else None


def run_9_6(client: rc.RouterClient) -> None:
    """执行中取消 —— **两个分支都要验**。

    脚本阻塞在 Rhino 的 UI 线程上,不可抢占(`CancelAccepted` 的契约原文就是「受理不代表已停止」)。
    于是结果取决于宿主能否在排空窗口(30 s)内自己收尾:
      · 能  → 采用**宿主给的**终态。脚本确实跑完了,报 Cancelled 才是撒谎。
      · 不能 → router 放弃等待,自己产出 Cancelled。
    只测其中一个分支会把另一个分支的回归漏掉,而它们的正确答案是相反的。
    """
    state, accepted, finished = cancel_after(client, SLOW, wait_seconds=4)
    check("9.6a cancel hit a genuinely running run", state == "Running", f"state={state}")
    check("9.6a CancelRun accepted", accepted == "CancelAccepted", f"code={accepted}")
    check("9.6a host finished inside the drain window → its own terminal wins",
          finished is not None and rc.field(finished, "status") == "Succeeded",
          f"status={rc.field(finished,'status') if finished else 'no report'} (script outlives cancel: not preemptible)")

    state, accepted, abandoned = cancel_after(client, UNSTOPPABLE, wait_seconds=4)
    check("9.6b cancel hit a genuinely running run", state == "Running", f"state={state}")
    check("9.6b CancelRun accepted", accepted == "CancelAccepted", f"code={accepted}")
    check("9.6b host outlives the drain window → router publishes Cancelled",
          abandoned is not None and rc.field(abandoned, "status") == "Cancelled",
          f"status={rc.field(abandoned,'status') if abandoned else 'no report'}")

    # 来晚的取消必须是**另一个码**,否则调用方分不出「受理了」与「早就结束了」。
    late = client.cancel_run(rc.field(abandoned, "runId"))
    check("9.6 cancelling an already-terminal run says so distinctly",
          late == "RunAlreadyTerminal", f"code={late}")

    # **等到被遗弃的宿主运行真的跑完再复核。** router 在 30 s 排空后就发布了 Cancelled,
    # 而那段脚本还要再跑 ~20 s;立刻检查只能证明"此刻还没被改写"。
    # 迟到的宿主终态若能覆盖掉已发布的那份,唯一性就是假的 —— 而那正是要挡的东西。
    run_id = rc.field(abandoned, "runId")
    time.sleep(30)
    snapshot = client.get_run(run_id)
    check("9.6 the terminal survives the abandoned host run finishing later",
          rc.field(snapshot, "state") == "Terminal"
          and rc.field(rc.field(snapshot, "report"), "status") == "Cancelled",
          f"after wait: status={rc.field(rc.field(snapshot,'report'),'status')}")


def run_9_5(client: rc.RouterClient, exe: str | None, rounds: int) -> None:
    """同一批工作量:Router vs 原 per-call CLI。

    **CLI 已随 7.9 删除,所以这条从此需要显式给出一个旧构建的 exe 才能跑。**
    没给就跳过并说明理由 —— 留着让它每次都红,只会训练人去忽略整个驱动器;
    而悄悄不比,又和「比过了」分不出来。已录得的结论保存在 tasks.md 9.5 里
    (router 210 ms vs CLI 1835 ms = 8.8x,2026-07-28 真机)。
    """
    if not exe:
        check("9.5 router-vs-CLI comparison", True,
              "SKIPPED: 对照组 AiMoWindows.exe 已随 7.9 删除。要重跑请用 --exe 指向一个 pre-7.9 构建")
        return
    if not pathlib.Path(exe).exists():
        check("9.5 router-vs-CLI comparison", False, f"--exe 指向的文件不存在: {exe}")
        return

    # 先跑一次把编译缓存热起来。冷热必须分开报:第一次动作要付一整次 Roslyn 编译(~1.2 s),
    # 而**缓存跨动作存活**正是常驻 router 的主要收益之一 —— 把冷热混进一个平均值,
    # 恰好把要证明的那件事抹平了。
    client.execute(code_run(FAST))

    # **两边都必须真的成功。** 只比耗时不看结果,一个"飞快地返回 CompileFailed"的 router
    # 对上一个"慢吞吞地失败"的 CLI,照样能算出好看的加速比 —— 那是纯粹的假绿。
    started = time.time()
    router_ok = 0
    for _ in range(rounds):
        if rc.field(client.execute(code_run(FAST)), "success") is True:
            router_ok += 1
    router_ms = (time.time() - started) * 1000 / rounds

    with tempfile.TemporaryDirectory(prefix="aimo-cli-") as tmp:
        work = pathlib.Path(tmp)
        started = time.time()
        cli_ok = 0
        for _ in range(rounds):
            response = work / f"r-{uuid.uuid4()}.json"
            request = dict(code_run(FAST), ResponsePath=str(response))
            path = work / f"q-{uuid.uuid4()}.json"
            path.write_text(json.dumps(request), encoding="utf-8")
            done = subprocess.run([exe, "--skill-run", str(path)], capture_output=True, check=False)
            if done.returncode == 0 and response.exists():
                report = json.loads(response.read_text(encoding="utf-8"))
                if rc.field(report, "success") is True:
                    cli_ok += 1
        cli_ms = (time.time() - started) * 1000 / rounds

    check("9.5 both paths actually did the work", router_ok == rounds and cli_ok == rounds,
          f"router_ok={router_ok}/{rounds}  cli_ok={cli_ok}/{rounds}")

    factor = cli_ms / router_ms if router_ms else 0
    check("9.5 router is measurably faster per action",
          factor > 1.0 and router_ok == rounds and cli_ok == rounds,
          f"router={router_ms:.0f}ms  cli={cli_ms:.0f}ms  speedup={factor:.1f}x  (n={rounds})")


def main() -> int:
    parser = argparse.ArgumentParser(description="Router e2e driver (block I)")
    # CLI 已随 7.9 删除,所以不再是必填。给了就跑 9.5 的对照,不给就跳过并说明。
    parser.add_argument("--exe", help="pre-7.9 AiMoWindows.exe, only for the 9.5 comparison")
    parser.add_argument("--rounds", type=int, default=5)
    args = parser.parse_args()

    client = rc.RouterClient()
    # **时延基准必须排在破坏性用例之前。**
    # 9.6b 是故意让宿主跑过排空窗口的 —— router 放弃之后,那段脚本仍然堵着 Rhino 的 UI 线程。
    # 紧跟其后测时延,量到的是那条被遗弃脚本的尾巴,不是 router:首次这么排就把
    # 「router 快 8 倍」测成了「router 慢一倍」,而两次的被测代码一模一样。
    # 带上名字:lambda 的 __name__ 恒为 `<lambda>`,阶段整个抛出时报出来的会是
    # 六个一模一样的 `<lambda>`,而那正是最需要知道"是哪一段炸了"的时刻。
    for name, stage in (("9.1", lambda: run_9_1(client)),
                        ("9.2", lambda: run_9_2(client)),
                        ("9.4", lambda: run_9_4(client)),
                        ("9.5", lambda: run_9_5(client, args.exe, args.rounds)),
                        ("9.8", lambda: run_9_8(client)),
                        ("9.6", lambda: run_9_6(client))):
        try:
            stage()
        except Exception as error:            # 一个阶段炸掉不该掩盖其余阶段的结论
            check(name, False, f"{type(error).__name__}: {error}")

    failed = [name for name, ok, _ in results if not ok]
    print(f"\n=== {len(results) - len(failed)}/{len(results)} passed ===", flush=True)
    if failed:
        print("FAILED: " + ", ".join(failed), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
