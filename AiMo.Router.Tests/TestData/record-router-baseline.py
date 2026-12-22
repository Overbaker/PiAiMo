#!/usr/bin/env python3
"""Record the Router golden-output regression snapshot.

Drives the **Python reference client** (`skills/aimo/scripts/aimo_router_client.py`) against a
running `AiMo.Router.exe`. The old driver shelled out to `AiMoWindows.exe --skill-run`; that
per-call CLI no longer exists, and an old binary from git history would speak the retired
request-file/response-file protocol and emit v2-shaped reports -- precisely the shape task 7.1
retired as permanently mismatched (task 7.2 rewires this).

Writes `router-golden-v3.json` next to itself -- the path `RouterGoldenBaseline` reads. Once
task 7.5 records that file and drops the static `Skip`,
`RouterGoldenOutputTests.RecordedBaselineIsWellFormed` starts enforcing lane coverage and the
four required failure codes.

What the snapshot claims: only that today's Router still produces what it produced when the
snapshot was taken. It does **not** prove equivalence with another implementation -- there is
no second implementation left to compare against. Its value is drift detection.

Prerequisites, all checked before anything is recorded:
  * `AiMo.Router.exe` running (this script talks to its first-hop pipe);
  * a Rhino instance in `Ready`;
  * a Grasshopper endpoint on the **same** instance, for the gh-code lanes.

Two failure samples cannot be provoked from a script and must be recorded by hand --
`TargetChanged` and `TargetAiMoGHBusy` both need a second actor racing a live run.
`RecordedBaselineIsWellFormed` refuses the baseline until both codes are present.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone

HERE_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE_DIR.parents[1] / "skills" / "aimo" / "scripts"))
import aimo_router_client as rc  # noqa: E402

# 每个建会话的请求都必须带非空 AgentId —— router 在建会话之前就拒绝空的。
# 漏掉它,录出来的每一份"黄金样本"都会是一条 InvalidRequest:有报告、有稳定码、形状完全合法,
# 只是记录的不是被测的东西。那是最难看出来的一种坏基线。
AGENT = "golden-sample-recorder"

SCHEMA = "aimo.router-golden/v3"
HERE = pathlib.Path(__file__).resolve().parent
OUTPUT = HERE / "router-golden-v3.json"

RHINO_OK = """using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("golden sample: rhino code lane");
        return true;
    }
}
"""

RHINO_BROKEN = """using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        int missingSemicolon = 1
        return true;
    }
}
"""

GH_OK = """using AiMoCore;
using Rhino.Geometry;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        SetItem<int>("Count", 3);
        Result = true;
    }
}
"""

# 占住组件足够久,好让第二个 run 撞上它 —— `TargetAiMoGHBusy` 样本靠这个成立。
GH_SLOW = GH_OK.replace(
    "SetItem<int>(\"Count\", 3);",
    "System.Threading.Thread.Sleep(9000);\n        SetItem<int>(\"Count\", 3);")

GH_BROKEN = GH_OK.replace('SetItem<int>("Count", 3);', 'SetItem<int>("Count", 3)')

# scaffold 自己会拒的规格:两个端口名塌成同一个 C# 标识符,生成的脚本会重复声明。
SCAFFOLD_REJECTS = {
    "displayLabel": "Colliding Ports",
    "summary": "Two port names collapse onto one identifier.",
    "inputs": [
        {"name": "foo-bar", "type": "double", "access": "Item"},
        {"name": "foo bar", "type": "double", "access": "Item"},
    ],
    "outputs": [],
    "body": ["Result = 1;"],
}

COMPONENT_SPEC = {
    "displayLabel": "Golden Sample",
    "summary": "Baseline component used to record composer golden-output samples.",
    "inputs": [{"name": "Width", "type": "double", "access": "Item"}],
    "outputs": [{"name": "Count", "type": "int"}],
    "body": ["SetItem<int>(CountParam, 3);", "Result = true;"],
}


def code_run(kind: str, code: str, target_kind: str, host: str, timeout_seconds: int) -> dict:
    """A first-hop code-lane request. No `ResponsePath` -- that field died with the CLI."""
    run = rc.code_run(code, host, target_kind, timeout_seconds, agent_id=AGENT)
    run["kind"] = kind
    run["author"] = AGENT
    return run


def drive(client: "rc.RouterClient", run: dict) -> dict:
    """Execute one run and return its terminal report.

    A run that produces **no** report cannot serve as a baseline: the comparer would then be
    asserting against null and stay green for reasons unrelated to output. Fail loudly instead.
    """
    report = client.execute(run)
    if not report:
        raise RuntimeError(f"Router published no report for {run.get('runId')}; fix the environment and re-record.")
    return report


def drive_composer(client: "rc.RouterClient", action: str, spec: dict, host: str,
                   instance_id: str | None = None) -> dict:
    """Execute one composer call, capturing a refusal as data rather than letting it raise.

    The client turns an Error frame into `RouterError`, so a *failing* composer sample would
    otherwise abort the whole recording. The stable code/detail **is** what that sample is
    about, so store it in the same shape the comparer reads.
    """
    request = rc.compose_request(action, host, spec, "Grasshopper", 300,
                                 instance_id=instance_id, agent_id=AGENT)
    try:
        return client.compose(request)
    except rc.RouterError as refusal:
        return {"ok": False, "errorCode": refusal.code, "errorDetail": refusal.detail}


def sample(name: str, lane: str, expect_success: bool, request: dict | None, report: dict | None) -> dict:
    return {
        "Name": name,
        "Lane": lane,
        "ExpectSuccess": expect_success,
        "Request": request,
        "Report": report,
        "ComposerOutput": None,
    }


def composer_sample(name: str, lane: str, expect_success: bool, output: dict) -> dict:
    """Composer output is NOT an ExecutionReport.

    It is `{ok, displayLabel, outputPath, code, report, wireApplyReport, target}`, and its
    nested `report` is only a reduced summary. Forcing it into the Report field yields null
    for scaffold and a fragment for apply — and a fragment makes the comparer green for
    reasons that have nothing to do with output regression. Store it whole instead.
    """
    return {
        "Name": name,
        "Lane": lane,
        "ExpectSuccess": expect_success,
        "Request": None,
        "Report": None,
        "ComposerOutput": output,
    }


def record_busy(client: "rc.RouterClient", host: str, samples: list[dict]) -> str:
    """录 `TargetAiMoGHBusy`:一条长 run 占住组件,另一条在它跑着的时候进来。

    第二条**必须**用独立的 `RouterClient` —— 客户端是一请求一连接,共用一个实例会串行化,
    于是永远撞不出忙,而那正是这条样本要证明的东西。
    """
    outcome: dict[str, object] = {}

    def occupy() -> None:
        try:
            rc.RouterClient().execute(rc.code_run(GH_SLOW, host, "Grasshopper", 90, agent_id=AGENT + "-occupy"))
        except rc.RouterError:
            pass   # 占位方本身的结果不进基线;它只负责把组件占住。

    def intrude() -> None:
        time.sleep(2.5)   # 等占位方真的进到解算里,否则第二条会在它之前落地
        run = rc.code_run(GH_OK, host, "Grasshopper", 60, agent_id=AGENT + "-intrude")
        try:
            outcome["run"], outcome["report"] = run, rc.RouterClient().execute(run)
        except rc.RouterError as refusal:
            outcome["error"] = refusal

    first = threading.Thread(target=occupy)
    second = threading.Thread(target=intrude)
    first.start(); second.start(); first.join(); second.join()

    if "report" not in outcome:
        raise SystemExit(
            "Refusing to record: the intruding run never produced a report "
            f"({outcome.get('error')}). Without it the baseline would claim a code it never saw.")

    report = outcome["report"]
    code = rc.field(report, "ErrorCode")
    if code != "TargetAiMoGHBusy":
        raise SystemExit(
            f"Refusing to record: expected TargetAiMoGHBusy from the intruding run, got {code!r}. "
            "The two runs did not overlap -- lengthen GH_SLOW or the stagger and retry.")
    samples.append(sample("gh-code-target-busy", "gh-code", False, outcome["run"], report))
    return code


def record_target_changed(client: "rc.RouterClient", host: str, samples: list[dict]) -> str:
    """录 `TargetChanged`:递一个 `t=` 段与会话实际持有的组件不符的 handle。

    **这条曾长期被记成"只能手工录制",而那个方向是错的**(2026-08-06 回代码核实 + 真机验证)。
    旧说法是"要第二个动作方真的把目标换掉",但宿主 resume 时从**绑定**解析目标
    (`AiMo.Grasshopper/Pipeline/SessionHost.cs:288-300`),**完全不看 handle 的 `t=` 段**;
    `t=` 只由 router 在 resume **成功之后**核对
    (`RouterExecutionService.cs:691-700` → `TargetHandlePolicy.MatchesLiveTarget`)。
    绑定经线上改不了,所以"换目标"永远制造不出这个 mismatch ——
    **经线上唯一可达的形态就是一个段位对不上的 handle**(陈旧的、抄错的、从别的组件复制来的),
    而那正是这条检查存在的理由。

    必须用 **GH 代码 lane** 建会话:它默认 `GhComponent` scope,handle 才带得上 `t=`。
    六个 GH operation 组**全是 `GhDocument`**,走 operation lane 拿到的 handle 是 `t=-`。
    """
    minted = client.execute(rc.code_run(GH_OK, host, "Grasshopper", 60, agent_id=AGENT + "-tc"))
    handle = rc.field(minted, "TargetHandle") or ""
    # 首跑成不成功不重要 —— 组件参不参与解算与本样本无关,要的只是一个带 t= 的 handle。
    if not handle or "/t=-/" in handle:
        raise SystemExit(
            f"Refusing to record: no component-scoped handle was minted ({handle!r}). "
            "TargetChanged needs a GH **code lane** session; the operation lane yields 't=-'.")

    # **只改 `t=` 一段。** `s=` 必须原样,否则 MatchesLiveSession 会先失败,
    # 于是录到的是另一个码,而这条样本要的是 TargetChanged。
    stale = "/".join("t=deadbeef" if part.startswith("t=") else part for part in handle.split("/"))
    run = rc.code_run(GH_OK, "", "Grasshopper", 60, target_ref=stale, agent_id=AGENT + "-tc")
    report = client.execute(run)

    code = rc.field(report, "ErrorCode")
    if code != "TargetChanged":
        raise SystemExit(
            f"Refusing to record: expected TargetChanged from the stale handle, got {code!r}. "
            "占位样本入仓即视为基线不完整。")
    samples.append(sample("gh-code-target-changed", "gh-code", False, run, report))
    return code


def pick_hosts(client: "rc.RouterClient", want_gh: bool) -> tuple[str, str]:
    """Choose one instance that serves **both** lanes, and report the Rhino version it runs.

    Recording the two lanes against different instances would put two processes' behaviour in
    one snapshot -- and a later mismatch could then be either a regression or just a different
    host. Requiring one common instance removes that ambiguity.
    """
    instances = client.list_instances()
    if not instances:
        raise RuntimeError("No host instances. Start Rhino (and Grasshopper) before recording.")

    def ready(kind: str) -> dict[str, dict]:
        return {rc.field(i, "HostInstanceId"): i for i in instances
                if rc.field(i, "Kind") == kind and rc.field(i, "State") == "Ready"}

    rhino = ready("Rhino")
    if not rhino:
        raise RuntimeError("No Rhino instance is Ready.")

    chosen = None
    if want_gh:
        common = set(rhino) & set(ready("Grasshopper"))
        if not common:
            raise RuntimeError(
                "No single instance serves both Rhino and Grasshopper. Load Grasshopper in the "
                "same Rhino process, or re-record the gh lanes separately.")
        chosen = sorted(common)[0]
    else:
        chosen = sorted(rhino)[0]

    version = rc.field(rhino[chosen], "ProductVersion") or ""
    if not version:
        raise RuntimeError("ListInstances reported no ProductVersion; the baseline would record an unknown host.")
    return chosen, version


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Record the Router golden-output regression snapshot")
    parser.add_argument("--commit", help="commit being recorded; read from git when omitted")
    parser.add_argument("--busy-instance-id",
                        help="AiMoGH component instance id for the composer-apply lane")
    parser.add_argument("--composer-only", action="store_true", help="record only the composer lanes")
    parser.add_argument("--skip-composer", action="store_true", help="record only the skill lanes")
    args = parser.parse_args(argv)

    commit = args.commit or subprocess.run(
        ["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, check=False).stdout.strip()
    if not commit:
        # 一份不知道录自哪个 commit 的基线,在它与实现分歧的那天**无法判断该改哪一边** ——
        # 那正是基线唯一的用途。宁可不录。
        # 真机镜像通常不是 git 仓库(`git rev-parse` 在那里拿不到东西),此时必须显式 `--commit`。
        raise SystemExit(
            "Refusing to record: no commit. Pass --commit explicitly -- the recording host is "
            "usually not a git checkout, and a baseline of unknown provenance cannot be adjudicated.")

    # 一条"成功"样本若录到失败,比较器会为**与回归无关**的理由变绿。宁可当场炸掉。
    def assert_matches_expectation(name: str, expect_success: bool, report: dict) -> None:
        actual = rc.field(report, "Success")
        if bool(actual) == expect_success:
            return
        raise SystemExit(
            f"Refusing to record: sample '{name}' expected Success={expect_success} but the router "
            f"returned Success={actual} (ErrorCode={rc.field(report, 'ErrorCode')!r}). "
            "Fix the environment -- a baseline that disagrees with its own expectation is worse than none.")

    client = rc.RouterClient()
    # 宿主版本**从 ListInstances 取**,不再要求调用方手输。
    # 旧版把它做成必填参数并注明"只能靠问",因为报告里没有这个字段;
    # v3 的实例发现回报 ProductVersion,于是可以直接读到真值 —— 手输的那个版本号谁也验不了。
    host, host_version = pick_hosts(client, want_gh=not args.composer_only or not args.skip_composer)

    samples: list[dict] = []

    def record(name: str, lane: str, expect_success: bool, kind: str, code: str, target: str,
               timeout_seconds: int = 120) -> dict:
        run = code_run(kind, code, target, host, timeout_seconds)
        report = drive(client, run)
        assert_matches_expectation(name, expect_success, report)
        samples.append(sample(name, lane, expect_success, run, report))
        return report

    if not args.composer_only:
        record("rhino-code-success", "rhino-code", True, "CSharpCode", RHINO_OK, "Rhino")
        record("rhino-code-compile-failed", "rhino-code", False, "CSharpCode", RHINO_BROKEN, "Rhino")

        # **`rhino-code-request-expired` 不再自动录制**(2026-08-05 重写 7.2 时实测发现)。
        #
        # 过期请求在**帧解析层**就被拒:`RouterControlPipeProtocol.ValidateDeadline` 判 `DeadlineUtc`
        # 已过 → 直接回 **Error 帧**,`ExecuteAsync` 一次都没跑。
        # (`RouterExecutionService` 里那条 RequestExpired 因此**经管道不可达**,只在进程内/测试里到得了。)
        #
        # 于是这条样本根本没有 `ExecutionReport` 可录,而 `RouterGoldenSample` 只有
        # `Report` 与 `ComposerOutput` 两个槽,装不下一个 Error 帧。
        # 硬塞会得到一份"有样本、无内容"的基线 —— 比缺这条更坏,因为比较器会为此变绿。
        # 要覆盖它,得先给基线模型加一个 error-frame 槽并给比较器配规则,那超出 7.2 的范围。

        record("gh-code-success", "gh-code", True, "GhCode", GH_OK, "Grasshopper")
        record("gh-code-compile-failed", "gh-code", False, "GhCode", GH_BROKEN, "Grasshopper")

        op = rc.operation_run("describe_capabilities", "1.0.0", host, {}, "Rhino", 60, agent_id=AGENT)
        op_report = drive(client, op)
        assert_matches_expectation("operation-success", True, op_report)
        samples.append(sample("operation-success", "operation", True, op, op_report))

        bad = rc.operation_run("no_such_operation", "1.0.0", host, {}, "Rhino", 60, agent_id=AGENT)
        bad_report = drive(client, bad)
        assert_matches_expectation("operation-not-found", False, bad_report)
        samples.append(sample("operation-not-found", "operation", False, bad, bad_report))

        # `TargetAiMoGHBusy`:**可以脚本化**(2026-08-05 实测)。
        # 旧版把它连同 `TargetChanged` 一起列为"只能手工录",那是**单发 CLI 时代的限制** ——
        # 一个进程一次只发得出一个请求,自然撞不出忙。参考客户端是一请求一连接,
        # 开两条并发连接即可:第一条占住组件,第二条在它跑着的时候进来。
        busy = record_busy(client, host, samples)
        print(f"  gh-code-target-busy -> {busy}", file=sys.stderr)

        # `TargetChanged`:**同样可以脚本化**(2026-08-06 实测,见 tasks.md 15.17)。
        # 旧版说它"只能手录"并给了一个错误的方向(要第二个动作方换目标)——
        # 那在结构上走不通,详见 record_target_changed 的注释。
        changed = record_target_changed(client, host, samples)
        print(f"  gh-code-target-changed -> {changed}", file=sys.stderr)

    if not args.skip_composer:
        samples.append(composer_sample(
            "composer-scaffold-success", "composer-scaffold", True,
            drive_composer(client, "ComponentScaffold", COMPONENT_SPEC, host)))

        # scaffold 自己就会拒的规格。空 body 不行 —— 那是 **apply** 专有的校验,
        # scaffold 刻意接受它并生成一个占位实现,拿它当 scaffold 的失败样本等于没测到 scaffold。
        samples.append(composer_sample(
            "composer-scaffold-invalid-spec", "composer-scaffold", False,
            drive_composer(client, "ComponentScaffold", SCAFFOLD_REJECTS, host)))

        samples.append(composer_sample(
            "composer-apply-success", "composer-apply", True,
            drive_composer(client, "ComponentApply", COMPONENT_SPEC, host, args.busy_instance_id)))
        samples.append(composer_sample(
            "composer-apply-empty-body", "composer-apply", False,
            drive_composer(client, "ComponentApply", dict(COMPONENT_SPEC, body=[]), host)))

    # 2026-08-06:**再没有需要手工补录的样本了。** 这里原先印着一段「TargetChanged 只能手录」的提示,
    # 连同两次失败尝试(run 在飞时建第二块画布 / GH 文档 id 跨关开稳定)。
    # 那个方向从一开始就走不通,原因见 record_target_changed 的注释;
    # 换成"递一个段位对不上的 handle"之后它就是脚本化的了。
    # 四个必需码(CompileFailed / TargetChanged / TargetAiMoGHBusy / OperationNotFound)现已全部自动录制。

    OUTPUT.write_text(json.dumps({
        "SchemaVersion": SCHEMA,
        "RecordedCommit": commit,
        "HostVersion": host_version,
        "RecordedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "Samples": samples,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"wrote {len(samples)} samples from instance {host} (Rhino {host_version}) to {OUTPUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
