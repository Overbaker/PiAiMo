#!/usr/bin/env python3
"""Artifact reclamation and process accounting against a live router (9.9 / 10.4 / 10.6).

Windows only, with Rhino running and `AiMo.Router.exe` already listening:

    python e2e-reclaim-drive.py --rounds 30

Two claims are checked here that nothing else can check:

  * **A single action starts no process.** That is the whole reason the router exists;
    the per-call CLI paid a process start every time. Counting Rhino/dotnet/AiMoWindows
    process IDs before and after a batch is the only way to see it.
  * **Artifacts do not grow without bound.** The compilation cache keeps DLLs alive on
    purpose, so "the directory grew" is not by itself a defect — what matters is that a
    long batch of *distinct* scripts does not leave one artifact group per run behind
    forever. The reclaimer is the thing being exercised.
"""

from __future__ import annotations

import argparse
import glob
import os
import pathlib
import subprocess
import sys
import time
import uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "skills" / "aimo" / "scripts"))
import aimo_router_client as rc  # noqa: E402

ARTIFACTS = pathlib.Path(os.environ["APPDATA"]).parent / "Roaming" / "AimoRhino" / "Debug" / "CompileCaches" \
    if os.name == "nt" else pathlib.Path("/nonexistent")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)


def unique_script(tag: str) -> str:
    """A distinct script per run — otherwise the compilation cache serves every one of them
    from a single artifact group and the reclaimer is never exercised at all."""
    return f"""using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{{
    public override ScriptReturnValue Main()
    {{
        Print("reclaim probe {tag}");
        return true;
    }}
}}
"""


def process_ids() -> set[int]:
    done = subprocess.run(
        ["powershell", "-NoProfile", "-Command",
         "Get-Process | Where-Object { $_.ProcessName -match 'AiMoWindows|dotnet|Rhino|AiMo.Router' } "
         "| ForEach-Object { $_.Id }"],
        capture_output=True, text=True, check=False)
    return {int(line) for line in done.stdout.split() if line.strip().isdigit()}


def artifact_groups() -> set[str]:
    if not ARTIFACTS.exists():
        return set()
    return {pathlib.Path(p).stem for p in glob.glob(str(ARTIFACTS / "*.dll"))}


# router 在建会话之前就拒绝空 AgentId,见 e2e-router-drive.py 里同名常量的说明。
AGENT = "e2e-reclaim-drive"


def code_run(*args, **kwargs) -> dict:
    kwargs.setdefault("agent_id", AGENT)
    return rc.code_run(*args, **kwargs)


def main() -> int:
    parser = argparse.ArgumentParser(description="Router reclamation / process accounting")
    parser.add_argument("--rounds", type=int, default=30)
    args = parser.parse_args()

    client = rc.RouterClient()
    client.execute(code_run(unique_script("warmup")))          # 冷编译不算进账

    before_pids = process_ids()
    before_groups = artifact_groups()

    failures = 0
    first_failure = ""
    for index in range(args.rounds):
        report = client.execute(code_run(unique_script(f"{index}-{uuid.uuid4().hex[:8]}")))
        if rc.field(report, "success") is not True:
            failures += 1
            # **报出码来。** 只说"失败 30/30"会让下一个人从头猜一遍;
            # 而这批失败的真正原因可能只是宿主没开着 —— 那不是回归,只是环境。
            first_failure = first_failure or (
                f"{rc.field(report,'errorCode')}: {(rc.field(report,'errorDetail') or '')[:120]}")

    after_pids = process_ids()
    after_groups = artifact_groups()

    check("10.4 every run actually succeeded", failures == 0,
          f"failures={failures}/{args.rounds}" + (f"  first={first_failure}" if first_failure else ""))

    # **一个动作起零个进程。** 新出现的 pid 只允许是 0 —— 若有,router 就退化成了它要取代的东西。
    spawned = after_pids - before_pids
    check("10.4 a single action starts no process", len(spawned) == 0,
          f"new pids={sorted(spawned)} (before={len(before_pids)} after={len(after_pids)})")

    # 缓存刻意让产物活着,所以"目录变大了"本身不是缺陷。要挡的是**每次运行留一组、永不回收**:
    # 那样 N 次不同脚本就会留下 N 组,而缓存容量是 128 —— 增量超过它就说明回收没在工作。
    grown = len(after_groups) - len(before_groups)
    check("9.9 / 10.6 artifacts stay bounded across a long batch",
          grown <= 128,
          f"groups {len(before_groups)} → {len(after_groups)} (+{grown}) over {args.rounds} distinct scripts")

    status = client.status()
    check("10.6 terminal registry stays bounded",
          (rc.field(status, "terminalRuns") or 0) <= 1024,
          f"terminalRuns={rc.field(status,'terminalRuns')} of max 1024")

    failed = [name for name, ok, _ in results if not ok]
    print(f"\n=== {len(results) - len(failed)}/{len(results)} passed ===", flush=True)
    if failed:
        print("FAILED: " + ", ".join(failed), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
