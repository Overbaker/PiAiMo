#!/usr/bin/env python3
"""A full typed-operation round trip against a live Rhino (task 13.4).

Windows only, with Rhino running and `AiMo.Router.exe` already listening:

    python e2e-rhino-operation-demo.py

Five steps, each one self-verifying — a step that cannot prove its own claim fails the
run rather than printing something reassuring:

    1. describe_capabilities   建会话,取 TargetHandle 与世代;确认接下来两个操作真在目录里
    2. get_document_summary    记下基线 objectCount
    3. create_object           带上一步报回的世代建一个球 → 恰好一个 CreatedId,世代 N→N+1
    4. select_objects          消费上一步的 CreatedId
    5. get_document_summary    **只带 handle**(不带实例 id)→ 回到同一文档,且球真的在里面

Everything goes through `aimo_router_client.py`, so a run of this file also exercises
the delivered reference client rather than a second, privately-correct copy of it.

This file is a **verification driver**, not a deliverable: it lives beside
`e2e-router-drive.py` / `e2e-reclaim-drive.py`, while `skills/aimo/scripts/` keeps its
single identity as the reference client handed to callers.

`RouterGuardTests.RhinoOperationDemo_BuildsASequenceTheServerDeserialisesIntact` drives
`run_demo` with a fake client on machines with no Rhino, so the request shapes below stay
honest even when nobody runs this for real. That guard checks the **shapes**; only a real
run checks that Rhino actually drew a sphere.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "skills" / "aimo" / "scripts"))  # 仓库根 / skills/…
import aimo_router_client as rc  # noqa: E402

# 每个建会话的请求都必须带同一个非空 AgentId。非空是硬要求(router 在建会话之前就拒绝空的);
# **同一个**是这份 demo 的要求 —— 绑定的键含 AgentId,中途换一个,第 5 步的 resume 就会落空。
AGENT = "e2e-rhino-operation-demo"

EMPTY_GUID = "00000000-0000-0000-0000-000000000000"

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)
    return ok


class DemoFailed(RuntimeError):
    """一步没站住就不再往下走 —— 后面每一步都建立在它的产出上,硬跑下去只会报出一串
    互相掩盖的假失败,而真正的原因是第一条。"""


def require(name: str, ok: bool, detail: str = "") -> None:
    if not check(name, ok, detail):
        raise DemoFailed(name)


def succeeded(report: dict) -> str:
    """报告的一行摘要。失败时把错误码与细节都带出来 —— 只说"失败了"等于让人再跑一次。"""
    return (f"status={rc.field(report, 'status')} error={rc.field(report, 'errorCode')}"
            f" detail={rc.field(report, 'errorDetail')}")


def generation_of(report: dict) -> int:
    return int(rc.field(rc.field(report, "targetInfo"), "targetGeneration") or 0)


def document_of(report: dict) -> str:
    return str(rc.field(rc.field(report, "targetInfo"), "rhinoDocumentId") or "")


def pick_instance(client, wanted: str | None) -> str:
    """先 ListInstances 再选实例 —— router **不会**替你挑,哪怕只有一个在跑。

    多于一个就停下来问,不随手取第一个:两个 Rhino 一起开着时,静默取第一个会让整份 demo
    落在一个你没在看的窗口里,而每一条断言照样绿(真机上见过这个形态)。
    """
    instances = [x for x in client.list_instances()
                 if rc.field(x, "kind") == "Rhino" and rc.field(x, "hostInstanceId")]
    short = {rc.field(x, "hostInstanceShort"): rc.field(x, "hostInstanceId") for x in instances}

    if wanted:
        require(f"--instance {wanted} 在 ListInstances 里", wanted in short,
                f"可选: {sorted(short)}")
        return short[wanted]

    require("恰好一个 Rhino 实例在跑", len(instances) == 1,
            f"找到 {len(instances)} 个: {sorted(short)};多于一个时用 --instance <short> 指名")
    return rc.field(instances[0], "hostInstanceId")


def run_demo(client, host_instance_id: str) -> None:
    # —— 1. 建会话,并让宿主自己说出它支持什么 ——
    described = client.execute(rc.operation_run(
        "describe_capabilities", "1.0.0", host_instance_id=host_instance_id, agent_id=AGENT))
    require("1. describe_capabilities 成功", rc.field(described, "success") is True, succeeded(described))

    catalog = rc.field(rc.field(described, "payload"), "operations") or []
    names = {rc.field(x, "name") for x in catalog}
    # **先问目录,再调**。写死"它当然有 create_object"正是虚构操作名活下来的方式:
    # 假名字要到真机回 OperationNotFound 才现形,而那时已经分不清是名字错了还是转发坏了。
    require("1. 目录里真有本 demo 要用的两个操作",
            {"create_object", "select_objects"} <= names, f"目录 {len(names)} 条")

    handle = rc.field(described, "targetHandle") or ""
    require("1. 报告带回了可复用的 TargetHandle", handle.startswith("aimo:rhino/"), f"handle={handle!r}")

    # —— 2. 基线 ——
    before = client.execute(rc.operation_run(
        "get_document_summary", "1.0.0", host_instance_id=host_instance_id, agent_id=AGENT))
    require("2. get_document_summary 成功", rc.field(before, "success") is True, succeeded(before))

    document = document_of(before)
    baseline = int(rc.field(rc.field(before, "payload"), "objectCount") or 0)
    generation = generation_of(before)
    require("2. 报告指名了它读的那个 Rhino 文档", document not in ("", EMPTY_GUID), f"rhinoDocumentId={document}")

    # —— 3. 唯一一次改动。世代取自**上一份报告**,而不是某个记在别处的旧值 ——
    created = client.execute(rc.operation_run(
        "create_object", "1.0.0", host_instance_id=host_instance_id, agent_id=AGENT,
        parameters={"kind": "Sphere", "origin": {"x": 0, "y": 0, "z": 0}, "radius": 5.0},
        expected_generation=generation))
    require("3. create_object 成功", rc.field(created, "success") is True, succeeded(created))

    effects = rc.field(created, "effects")
    created_ids = rc.field(effects, "createdIds") or []
    require("3. 恰好建出一个对象",
            rc.field(effects, "createdCount") == 1 and len(created_ids) == 1,
            f"createdCount={rc.field(effects,'createdCount')} createdIds={created_ids}")
    require("3. 世代前进了整一格",
            generation_of(created) == generation + 1,
            f"{generation} → {generation_of(created)}")

    sphere = created_ids[0]
    print(f"    球 id={sphere}  世代 {generation} → {generation_of(created)}", flush=True)

    # —— 4. 上一步的产出真的能被下一步用上 ——
    selected = client.execute(rc.operation_run(
        "select_objects", "1.0.0", host_instance_id=host_instance_id, agent_id=AGENT,
        parameters={"ids": [sphere], "replace": True}))
    require("4. select_objects 成功", rc.field(selected, "success") is True, succeeded(selected))
    require("4. 选中的正是刚建出来的那一个",
            rc.field(rc.field(selected, "payload"), "selectedCount") == 1,
            f"selectedCount={rc.field(rc.field(selected,'payload'),'selectedCount')}")

    # —— 5. 只带 handle 回来。**不带实例 id** —— handle 的 h= 段已经指明了实例,
    #       再发一个空的 hostInstanceId 会在反序列化阶段就炸(缺陷 15.10a)。——
    resumed = client.execute(rc.operation_run(
        "get_document_summary", "1.0.0", target_ref=handle, agent_id=AGENT))
    require("5. 凭 handle 恢复会话成功", rc.field(resumed, "success") is True, succeeded(resumed))
    require("5. 回到的是同一个文档,不是一个新建的",
            document_of(resumed) == document, f"{document} vs {document_of(resumed)}")
    # 只看"回到同一个文档"证明不了第 3 步真的改成了东西 —— 球必须还在里面。
    require("5. 球还在文档里",
            int(rc.field(rc.field(resumed, "payload"), "objectCount") or 0) == baseline + 1,
            f"objectCount {baseline} → {rc.field(rc.field(resumed,'payload'),'objectCount')}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Rhino typed-operation demo (task 13.4)")
    parser.add_argument("--instance", help="ListInstances 里的 hostInstanceShort;只有一个实例时可省")
    args = parser.parse_args()

    client = rc.RouterClient()
    try:
        run_demo(client, pick_instance(client, args.instance))
    except DemoFailed:
        pass                                   # 已经报过了,别用一条堆栈把它盖住
    except Exception as error:
        check("demo", False, f"{type(error).__name__}: {error}")

    failed = [name for name, ok, _ in results if not ok]
    print(f"\n=== {len(results) - len(failed)}/{len(results)} passed ===", flush=True)
    if failed:
        print("FAILED: " + ", ".join(failed), flush=True)
    # 一条都没跑到也是失败 —— 空结果集与"全通过"在退出码上必须分得开。
    return 0 if results and not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
