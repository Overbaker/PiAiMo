#!/usr/bin/env python3
"""Reference client for the AiMo router's first hop.

This is a *runnable reference*, not a snippet: `python aimo_router_client.py status`
against a running router prints its real health frame, and `execute` runs a real
skill run and returns the real terminal report.

The machine-readable contract this file implements is `AiMo.Router/wire-spec.v3.json`
(also available as `AiMo.Router.exe --wire-spec`). A guard test asserts that the
verbs and framing here match the ones the router actually accepts, so this file
cannot quietly drift away from the server.

Deliberately dependency-free and single-file: the whole point is that a client
needs nothing but the standard library to talk to the router.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import struct
import sys
import time
import uuid
from typing import Any

VERSION = 3
MAX_FRAME_BYTES = 16 * 1024 * 1024

EXECUTE = "Execute"
COMPOSE = "Compose"
SEQUENCE = "Sequence"
GET_RUN = "GetRun"
CANCEL_RUN = "CancelRun"
STATUS = "Status"
LIST_INSTANCES = "ListInstances"
DESCRIBE_CAPABILITIES = "DescribeCapabilities"
DESCRIBE_LANE = "DescribeLane"


def user_scope(user_name: str | None = None) -> str:
    """Lowercase hex of the first 4 bytes of MD5(UTF8(userName)).

    The scope algorithm lives in ControlPipeNames on the C# side; this is the only
    thing a client has to reproduce, and it is reproduced here rather than passed
    in so that a client can find the router without being told where it is.

    The router computes its half from `Environment.UserName` -- the bare account name,
    with no domain. Pass `user_name` when the caller is **not** the account the router
    runs as: an agent reaching in over SSH is typically a different account, and it
    would otherwise derive a scope no router will ever answer on.

    Do not try to do this with the environment instead. `getpass.getuser()` returns the
    first non-empty of LOGNAME, USER, LNAME, USERNAME. SSH sessions typically populate
    the earlier ones, in which case exporting USERNAME changes nothing and reports
    nothing -- observed on a Windows OpenSSH host where all four were set to the same
    account. Which one decides is a property of how the session was started rather than
    of anything the caller stated, so an override that way is silent when it misses.
    That is the whole reason this is a parameter.
    """
    name = user_name or getpass.getuser()
    return hashlib.md5(name.encode("utf-8")).hexdigest()[:8]


def pipe_path(user_name: str | None = None) -> str:
    return r"\\.\pipe\AimoPipe_Router_" + user_scope(user_name)


def field(payload: Any, name: str) -> Any:
    """Read a frame field without caring about its case.

    The server serialises with Newtonsoft's default naming — member names go on the wire
    verbatim, so the frame carries `V` / `Kind` / `Execution`, not `v` / `kind` / `execution`.
    The other direction hides this: Newtonsoft binds incoming JSON case-insensitively, so a
    client that *sends* lowercase works fine and only breaks when it tries to *read* a reply.
    That asymmetry cost a full end-to-end run — every response looked like `v=None`.

    Matching case-insensitively is the fix rather than hard-coding PascalCase: it keeps the
    client working whichever convention the server settles on, and a client is exactly the
    place that should be liberal about it.
    """
    if not isinstance(payload, dict):
        return None
    if name in payload:
        return payload[name]
    lowered = name.lower()
    for key, value in payload.items():
        if key.lower() == lowered:
            return value
    return None


class RouterError(RuntimeError):
    """The router answered with an Error frame. `code` is stable and machine-readable."""

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


class RouterClient:
    """One request per connection: connect, send one frame, read one frame, close.

    That is the router's contract, not a simplification. It keeps the server's
    concurrency accounting exact — a connection's lifetime is a request's lifetime,
    so there is no such thing as a connected-but-idle slot holding a dispatch seat.
    """

    def __init__(self, user_name: str | None = None, path: str | None = None):
        self.path = path or pipe_path(user_name)

    # -- verbs -------------------------------------------------------------

    def status(self) -> dict[str, Any]:
        return field(self._call({"verb": STATUS}), "router")

    def list_instances(self) -> list[dict[str, Any]]:
        """Every live Rhino / Grasshopper instance.

        Call this first. `execute` needs a `hostInstanceId`, and the router will not
        pick one for you -- not even when only one instance is running. That refusal
        is the whole point: the per-user endpoint it replaces handed your request to
        an arbitrary process without saying so.
        """
        return field(self._call({"verb": LIST_INSTANCES}), "instances") or []

    def describe_capabilities(self) -> dict[str, Any]:
        """The operations the **router itself** executes, read from its live catalog.

        These are the ones that need no host at all -- reading a `.gh` file off disk
        touches neither Rhino nor Grasshopper. They therefore do **not** appear in the
        plugin-side `describe_capabilities` operation, and that operation's results do
        not appear here: the registry behind it is per-process, so neither side can
        speak for the other. Ask both; neither pretends to aggregate.
        """
        return field(self._call({"verb": DESCRIBE_CAPABILITIES}), "capabilities") or {}

    def describe_lane(self, host_instance_id: str, lane: str) -> dict[str, Any]:
        """One host lane's catalog ("AiMo.Rhino" or "AiMo.Grasshopper") with parameter and
        result schemas, asked of one named instance over the host control plane: no
        document target, so the Grasshopper lane is describable on its own. A host that
        predates it answers HostVersionUnsupported; the describe_capabilities operation
        remains its compatibility alias there.
        """
        frame = {"verb": DESCRIBE_LANE, "describeLane": {"hostInstanceId": host_instance_id, "lane": lane}}
        return field(self._call(frame), "capabilities") or {}

    def execute(self, run: dict[str, Any]) -> dict[str, Any]:
        """Submit a skill run and wait for its single terminal report."""
        return field(self._call({"verb": EXECUTE, "execute": {"run": run}}), "execution")

    def compose(self, compose: dict[str, Any]) -> dict[str, Any]:
        return field(self._call({"verb": COMPOSE, "compose": compose}), "composer")

    def sequence(self, sequence: dict[str, Any]) -> dict[str, Any]:
        """Run N steps under one admission and get ONE aggregate result back.

        A failed sequence still comes back as a Result, not an Error: what you need
        is which step failed and what the earlier ones did, and an Error frame carries
        only a code and a sentence -- the per-step reports would be thrown away.
        Check `ok` on the returned object.
        """
        return field(self._call({"verb": SEQUENCE, "sequence": sequence}), "sequence")

    def get_run(self, run_id: str) -> dict[str, Any]:
        """Retrieve a run's state or terminal report after a reconnect.

        Closing a client pipe does NOT cancel an accepted run — it keeps going to
        its terminal, its deadline, an explicit CancelRun, or router shutdown.
        This is how you pick the result back up.
        """
        return field(self._call({"verb": GET_RUN, "runId": run_id}), "run")

    def cancel_run(self, run_id: str) -> str:
        """Ask the router to cancel a run. Accepted is not the same as stopped:
        a host call already in progress cannot be preempted."""
        return field(self._call({"verb": CANCEL_RUN, "runId": run_id}), "code")

    # -- framing -----------------------------------------------------------

    def _call(self, frame: dict[str, Any]) -> dict[str, Any]:
        request = {"v": VERSION, "requestId": str(uuid.uuid4()), "runId": frame.pop("runId", str(uuid.UUID(int=0)))}
        request.update(frame)

        with open(self.path, "r+b", buffering=0) as pipe:
            _write_frame(pipe, json.dumps(request, ensure_ascii=False).encode("utf-8"))
            response = json.loads(_read_frame(pipe).decode("utf-8"))

        if field(response, "v") != VERSION:
            raise RouterError("InvalidRequest", f"router answered with v={field(response, 'v')}")
        if field(response, "kind") == "Error":
            raise RouterError(field(response, "code") or "", field(response, "detail") or "")
        return response


def _write_frame(pipe, payload: bytes) -> None:
    if len(payload) > MAX_FRAME_BYTES:
        raise ValueError(f"frame of {len(payload)} bytes exceeds the {MAX_FRAME_BYTES} byte limit")
    pipe.write(struct.pack("<I", len(payload)) + payload)
    pipe.flush()


def _read_frame(pipe) -> bytes:
    header = _read_exactly(pipe, 4)
    (length,) = struct.unpack("<I", header)
    if length > MAX_FRAME_BYTES:
        raise ValueError(f"declared frame length {length} is out of range")
    return _read_exactly(pipe, length)


def _read_exactly(pipe, count: int) -> bytes:
    """A pipe is a byte stream: a frame arriving in pieces is normal, not an error."""
    chunks = bytearray()
    while len(chunks) < count:
        chunk = pipe.read(count - len(chunks))
        if not chunk:
            raise EOFError("router closed the pipe mid-frame")
        chunks.extend(chunk)
    return bytes(chunks)


# -- request builders ------------------------------------------------------


def target_selector(
    target_kind: str = "Rhino",
    document_id: str | None = None,
    instance_id: str | None = None,
) -> dict[str, Any]:
    """The explicit target selector shared by every lane.

    Selectors are sent *as given*. This client never drops a field it thinks does not
    belong -- e.g. an `instance_id` on a Rhino target. Silently discarding a selector
    is exactly the failure this protocol was reshaped to remove: the caller named a
    target, the run went somewhere else, and nothing reported it.

    When a `TargetHandle` is also present the router requires the two to agree
    *exactly*; there is no precedence rule, a disagreement is `InvalidTargetHandle`.
    """
    selector: dict[str, Any] = {"kind": target_kind}
    if document_id:
        # update() rather than a literal subscript: the guard forbids literal string
        # keys outside field(), with no by-name exemptions -- that absence of
        # exemptions is exactly what makes it hold.
        selector.update({"rhinoDocumentId" if target_kind == "Rhino" else "documentId": document_id})
    if instance_id:
        selector.update({"instanceId": instance_id})
    return selector


def _envelope(
    *,
    host_instance_id: str,
    target: dict[str, Any],
    scope: str,
    timeout_seconds: int,
    target_ref: str | None,
    agent_id: str,
    conversation_id: str,
) -> dict[str, Any]:
    """The fields every `aimo.skill-run/v2` request carries, whatever the lane.

    `agent_id` is not decoration. The host only records a session binding when it is
    non-empty, and without that binding the `targetHandle` you get back **cannot be
    resumed** -- the handle parses, names a live instance, and still fails. Pass a
    stable identity for the orchestrator and keep passing the same one.

    `conversation_id` is trace-only: it attributes the run and comes back on the report,
    and it never locks, reserves or transfers a target, lease, queue slot or session. Two
    conversations may operate the same target; the document lease and `expected_generation`
    decide, not this.
    """
    deadline = time.gmtime(time.time() + timeout_seconds)
    envelope: dict[str, Any] = {
        "schemaVersion": "aimo.skill-run/v2",
        "runId": str(uuid.uuid4()),
        "target": target,
        "scope": scope,
        "deadlineUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", deadline),
    }
    # Omit the field entirely rather than send "": `hostInstanceId` is a GUID server-side, and an
    # empty string fails *deserialisation*, so the caller would get a parse error instead of the
    # real answer. Omitted, it arrives as the empty GUID -- which is exactly right when `targetRef`
    # carries the instance in its `h=` segment.
    if host_instance_id:
        envelope.update({"hostInstanceId": host_instance_id})
    if target_ref:
        envelope.update({"targetRef": target_ref})
    if agent_id:
        envelope.update({"agentId": agent_id})
    if conversation_id:
        envelope.update({"conversationId": conversation_id})
    return envelope


def code_run(
    code: str,
    host_instance_id: str = "",
    target_kind: str = "Rhino",
    timeout_seconds: int = 120,
    document_id: str | None = None,
    instance_id: str | None = None,
    target_ref: str | None = None,
    scope: str | None = None,
    agent_id: str = "",
    conversation_id: str = "",
) -> dict[str, Any]:
    """A minimal, valid `aimo.skill-run/v2` payload for the code lane.

    `hostInstanceId` names which Rhino/Grasshopper process runs this; get it from
    `list_instances()`. It may be omitted **only** when `target_ref` carries a handle,
    since the handle's `h=` segment already names the instance. `deadlineUtc` is
    required and must be under 10 minutes out -- without it a stuck run would hold one
    of only 16 active slots forever.

    `target_ref` is a canonical `TargetHandle` from a previous report. Passing it back
    makes this a *resume* on the same session and target instead of a fresh session.
    Keep passing it -- and pass `agent_id` too, or there is no binding to resume into.

    The code lane's scope is fixed by what a script needs: a Rhino document, or a
    Grasshopper *component* (a script has to be installed on one to solve at all).
    """
    request = _envelope(
        host_instance_id=host_instance_id,
        target=target_selector(target_kind, document_id, instance_id),
        scope=scope or ("RhinoDocument" if target_kind == "Rhino" else "GhComponent"),
        timeout_seconds=timeout_seconds,
        target_ref=target_ref,
        agent_id=agent_id,
        conversation_id=conversation_id)
    request.update({
        "kind": "CSharpCode" if target_kind == "Rhino" else "GhCode",
        "fullCode": code,
    })
    return request


def operation_run(
    name: str,
    version: str,
    host_instance_id: str = "",
    parameters: dict[str, Any] | None = None,
    target_kind: str = "Rhino",
    timeout_seconds: int = 120,
    document_id: str | None = None,
    instance_id: str | None = None,
    target_ref: str | None = None,
    scope: str | None = None,
    agent_id: str = "",
    conversation_id: str = "",
    expected_generation: int = 0,
    keep_inputs: bool | None = None,
) -> dict[str, Any]:
    """An `aimo.skill-run/v2` payload for the operation lane.

    `version` is **exact**: there is no `latest` and no range. An operation that exists
    at another version fails with `OperationVersionUnsupported` rather than silently
    running something the caller did not ask for.

    `expected_generation` is required (non-zero) by mutating operations: read it from
    the previous report's `TargetInfo.TargetGeneration`. It is how the host refuses to
    apply an edit computed against a document that has since moved on.

    `keep_inputs` is an envelope option, not a parameter: whether an operation that
    consumes input objects (booleans, extrude, loft, offset, pipe, project, split, sweep)
    keeps them. None (omitted) means keep. Send it only to a Router whose status
    `features` lists `OperationKeepInputs`; an older one refuses the unknown field.

    `scope` should be declared by the caller -- this client stays operation-agnostic and
    does not know which operations are host- or document-level. The defaults here are
    only the common case (`describe_capabilities` gives each operation's real target
    level): a Grasshopper operation usually acts on the *canvas*, not on one component,
    so it defaults to `GhDocument`. Pass `GhComponent` explicitly for the ones that
    genuinely address a component.
    """
    request = _envelope(
        host_instance_id=host_instance_id,
        target=target_selector(target_kind, document_id, instance_id),
        scope=scope or ("RhinoDocument" if target_kind == "Rhino" else "GhDocument"),
        timeout_seconds=timeout_seconds,
        target_ref=target_ref,
        agent_id=agent_id,
        conversation_id=conversation_id)
    request.update({
        "kind": "Operation",
        "operationName": name,
        "operationVersion": version,
        # Always present, `{}` when there are none: the router rejects an operation
        # request with no parameters object at all.
        "parameters": parameters or {},
    })
    if expected_generation:
        request.update({"expectedGeneration": expected_generation})
    if keep_inputs is not None:
        request.update({"keepInputs": keep_inputs})
    return request


def compose_request(
    action: str,
    host_instance_id: str,
    spec: dict[str, Any],
    target_kind: str = "Grasshopper",
    timeout_seconds: int = 300,
    document_id: str | None = None,
    instance_id: str | None = None,
    output_path: str = "",
    agent_id: str = "",
    conversation_id: str = "",
) -> dict[str, Any]:
    """A `Compose` payload. `action` is `ComponentScaffold` or `ComponentApply`.

    `agent_id` must be non-empty: composer opens a session per step and the router
    refuses an empty AgentId before creating one. Unlike `execute`, the compose frame
    is flat -- it does not wrap a run -- so the identity has to be carried here.

    Composer is its own verb, not a lane of `Execute`: one apply is several runs on a
    locked target, and the router keeps them under a single admission so an apply
    cannot eat the concurrency limit by itself.
    """
    deadline = time.gmtime(time.time() + timeout_seconds)
    envelope: dict[str, Any] = {
        "runId": str(uuid.uuid4()),
        "hostInstanceId": host_instance_id,
        "action": action,
        "spec": spec,
        "outputPath": output_path,
        "target": target_selector(target_kind, document_id, instance_id),
        "deadlineUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", deadline),
    }
    if agent_id:
        envelope.update({"agentId": agent_id})
    if conversation_id:
        envelope.update({"conversationId": conversation_id})
    return envelope


def sequence_step(
    kind: str,
    operation: str = "",
    operation_version: str = "",
    parameters: dict[str, Any] | None = None,
    code: str = "",
    expected_generation: int = 0,
    description: str = "",
    keep_inputs: bool | None = None,
) -> dict[str, Any]:
    """One step. `kind` is `Operation`, `CSharpCode` or `GhCode`.

    An operation step names an operation and carries no code; a code step carries code
    and names no operation. The router refuses the mixed shapes before running the
    first step -- a step written wrong that has already changed the document is worse
    than a request refused whole.
    """
    step: dict[str, Any] = {"kind": kind, "description": description}
    if kind == "Operation":
        step.update({
            "operationName": operation,
            "operationVersion": operation_version,
            "parameters": parameters or {},
        })
    else:
        step.update({"fullCode": code})
    if expected_generation:
        step.update({"expectedGeneration": expected_generation})
    if kind == "Operation" and keep_inputs is not None:
        step.update({"keepInputs": keep_inputs})
    return step


def sequence_request(
    host_instance_id: str,
    steps: list[dict[str, Any]],
    on_failure: str = "Abort",
    target_kind: str = "Rhino",
    timeout_seconds: int = 300,
    document_id: str | None = None,
    instance_id: str | None = None,
    agent_id: str = "",
    conversation_id: str = "",
) -> dict[str, Any]:
    """A `Sequence` payload: one call, N steps, one aggregate result.

    `on_failure` is `Abort` or `Continue`. `Rollback` is refused with a reason --
    each step takes its own undo record, so rolling an earlier one back would mean the
    document-wide undo, which can discard work this sequence never touched.

    `target` applies to the FIRST step only. Whatever that step lands on becomes the
    lock for the rest: a later step that hits a different document fails the whole
    sequence with TargetChanged rather than quietly editing the wrong thing.

    `deadlineUtc` is one absolute budget for the whole sequence, passed to every step
    unchanged -- there is no per-step allowance. If it expires, `failedStepIndex` says
    where it stopped.
    """
    deadline = time.gmtime(time.time() + timeout_seconds)
    envelope: dict[str, Any] = {
        "runId": str(uuid.uuid4()),
        "hostInstanceId": host_instance_id,
        "onFailure": on_failure,
        "steps": steps,
        "target": target_selector(target_kind, document_id, instance_id),
        "deadlineUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", deadline),
    }
    if agent_id:
        envelope.update({"agentId": agent_id})
    if conversation_id:
        envelope.update({"conversationId": conversation_id})
    return envelope


def _kind_of(target_ref: str | None) -> str:
    """The target kind a handle states, so --target need not repeat it.

    A handle that disagrees with the selectors is rejected outright -- there is no
    precedence rule -- so deriving the kind from it is the only way to be sure the two
    agree without making the caller type it twice.
    """
    if target_ref and target_ref.startswith("aimo:gh/"):
        return "Grasshopper"
    return "Rhino"


def _use_utf8_stdio() -> None:
    """Make stdin/stdout/stderr UTF-8 regardless of the console locale.

    Without this, `sys.stdin.read()` and `print(...)` use the process default encoding:
    under cp950 (and friends) a CJK comment in C# piped on stdin reads as mojibake, and
    printing a CJK result raises UnicodeEncodeError after the run already happened.
    The pipe frames are unaffected either way: they are encoded explicitly as UTF-8.

    stdin uses utf-8-sig so a BOM from an editor-saved file is dropped rather than
    passed into the script as U+FEFF. Streams that cannot be reconfigured (None under
    pythonw, or replaced by a caller) are left alone. `reconfigure` needs Python 3.7+.
    """
    for stream, encoding in ((sys.stdin, "utf-8-sig"), (sys.stdout, "utf-8"), (sys.stderr, "utf-8")):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding=encoding)


def main(argv: list[str] | None = None) -> int:
    _use_utf8_stdio()
    parser = argparse.ArgumentParser(description="AiMo router reference client")
    parser.add_argument(
        "verb",
        choices=["status", "execute", "operation", "compose", "sequence",
                 "get-run", "cancel-run", "pipe-name", "list-instances",
                 "describe-capabilities"])
    parser.add_argument("--code", help="C# script for execute; reads stdin when omitted")
    # No default: compose is Grasshopper-only, and a handle already states its own kind.
    # Defaulting to Rhino silently built Rhino selectors for both.
    parser.add_argument("--target", choices=["Rhino", "Grasshopper"])
    parser.add_argument("--run-id", help="run id for get-run / cancel-run")
    parser.add_argument("--host-instance-id", help="target instance; see list-instances")
    parser.add_argument("--document-id", help="optional document to bind the session to")
    parser.add_argument("--instance-id", help="optional Grasshopper component to target")
    parser.add_argument(
        "--target-ref",
        help="canonical TargetHandle from a previous report; resumes that session and target")
    parser.add_argument("--scope", help="Host | RhinoDocument | GhDocument | GhComponent")
    parser.add_argument("--operation", help="operation name for the operation verb")
    parser.add_argument("--operation-version", help="exact operation version; no latest, no ranges")
    parser.add_argument("--parameters", help="operation parameters as JSON; reads stdin when omitted")
    parser.add_argument("--pipe-user",
                        help="SELECTS WHICH ROUTER TO TALK TO. IT GRANTS NOTHING. The pipe's ACL "
                             "still admits only the account that owns it, so naming an account you "
                             "have no rights to gets you a refusal, not access. Give the bare "
                             "account name the *router* process runs under, with no domain prefix, "
                             "when that is not the account running this client -- e.g. an agent "
                             "connected over SSH as an administrator while the router runs as a "
                             "domain user. Omit it to use the account running this client.")
    parser.add_argument("--agent-id", default="",
                        help="stable orchestrator identity; required for execute/operation/compose. "
                             "The router rejects an empty AgentId before it creates a session, "
                             "because a session with no agent identity cannot be bound and its "
                             "handle could never resume. Use the same value across every call "
                             "that should share a session.")
    parser.add_argument("--conversation-id", default="",
                        help="trace-only attribution echoed on the report; never locks, reserves "
                             "or transfers a target, lease, queue slot or session")
    parser.add_argument("--expected-generation", type=int, default=0,
                        help="required non-zero for mutating operations; see TargetInfo.TargetGeneration")
    parser.add_argument("--action", help="ComponentScaffold | ComponentApply")
    parser.add_argument("--steps", help="sequence steps as a JSON array; reads stdin when omitted")
    parser.add_argument("--on-failure", default="Abort",
                        help="Abort | Continue. Rollback is refused: each step takes its own undo "
                             "record, so rolling an earlier step back would mean the document-wide undo")
    parser.add_argument("--spec", help="composer spec as JSON; reads stdin when omitted")
    parser.add_argument("--output-path", default="", help="router-side path to write composed code to")
    parser.add_argument("--timeout-seconds", type=int, default=120)
    args = parser.parse_args(argv)

    # 显式给了却是空的,不能当作"没给"。两种空值各有各的错法,都无声:
    # `""` 会走 `or` 回落成当前账号(调用方点了名却连去自己那里);
    # `"   "` 在 Python 里是**真值**,于是直接拿三个空格算出一个谁也不在监听的作用域。
    # **这条检查必须排在所有 verb 分支之前** —— `pipe-name` 会提前 return,
    # 放在它后面等于对最常用来自查的那条路径不设防。
    if args.pipe_user is not None and not args.pipe_user.strip():
        print("--pipe-user was given but is empty. Omit it to use the account running this client, "
              "or name the account the router runs under; an empty value cannot mean either.",
              file=sys.stderr)
        return 2

    # 域前缀会被原样喂进 MD5,算出一个谁也不在监听的作用域 —— 又一种无声的走错门。
    # 宿主那半边取的是 `Environment.UserName`,它本来就不带域。
    if args.pipe_user and ("\\" in args.pipe_user or "/" in args.pipe_user or "@" in args.pipe_user):
        bare = args.pipe_user.replace("/", "\\").split("\\")[-1].split("@")[0]
        print(f"--pipe-user must be the bare account name, without a domain: got "
              f"{args.pipe_user!r}, did you mean {bare!r}? The router derives its half from "
              "Environment.UserName, which carries no domain; a qualified name hashes to a scope "
              "nothing is listening on.", file=sys.stderr)
        return 2

    if args.verb == "pipe-name":
        print(pipe_path(args.pipe_user))
        return 0

    # Only the session-creating verbs need an agent identity; status/list-instances/get-run
    # never bind a session. Refuse here rather than send a request the router will reject —
    # the caller learns which of its own arguments is missing.
    if args.verb in ("execute", "operation", "compose", "sequence") and not args.agent_id.strip():
        print("--agent-id is required: the router rejects an empty AgentId before creating a "
              "session, because such a session cannot be bound and its handle could never resume",
              file=sys.stderr)
        return 2

    client = RouterClient(args.pipe_user)
    try:
        if args.verb == "status":
            print(json.dumps(client.status(), indent=2, ensure_ascii=False))
        elif args.verb == "list-instances":
            print(json.dumps(client.list_instances(), indent=2, ensure_ascii=False))
        elif args.verb == "describe-capabilities":
            print(json.dumps(client.describe_capabilities(), indent=2, ensure_ascii=False))
        elif args.verb in ("execute", "operation"):
            # A handle already names the instance in its `h=` segment, so it stands in
            # for --host-instance-id. Refuse here rather than send a request the router
            # will reject: the error is about the caller's own missing choice.
            # `--scope Host` addresses no host at all: those operations run inside the
            # router. Demanding an instance there would make them unreachable exactly when
            # they are most useful -- with nothing running. Every other scope still must
            # name its host, because the router will not pick one for you.
            # Only the operation lane can be targetless: the code lane always compiles
            # against a live host's reference set, so `--scope Host` on `execute` names
            # nothing that could run it. Exempting it too would trade a local error for
            # a round trip that fails further away from the mistake.
            targetless = args.verb == "operation" and args.scope == "Host"
            if not targetless and not args.host_instance_id and not args.target_ref:
                print("--host-instance-id is required (or --target-ref); run list-instances first",
                      file=sys.stderr)
                return 2
            kind = args.target or _kind_of(args.target_ref)
            if args.verb == "execute":
                code = args.code if args.code is not None else sys.stdin.read()
                run = code_run(
                    code, args.host_instance_id or "", kind, args.timeout_seconds,
                    args.document_id, args.instance_id, args.target_ref, args.scope,
                    args.agent_id, args.conversation_id)
            else:
                if not args.operation or not args.operation_version:
                    print("--operation and --operation-version are both required", file=sys.stderr)
                    return 2
                raw = args.parameters if args.parameters is not None else sys.stdin.read()
                run = operation_run(
                    args.operation, args.operation_version, args.host_instance_id or "",
                    json.loads(raw) if raw.strip() else {}, kind, args.timeout_seconds,
                    args.document_id, args.instance_id, args.target_ref, args.scope,
                    args.agent_id, args.conversation_id, args.expected_generation)
            print(f"runId={field(run, 'runId')}", file=sys.stderr)
            report = client.execute(run)
            print(json.dumps(report, indent=2, ensure_ascii=False))
            return 0 if field(report, "success") else 1
        elif args.verb == "compose":
            if not args.host_instance_id:
                print("--host-instance-id is required; run list-instances first", file=sys.stderr)
                return 2
            if not args.action:
                print("--action is required (ComponentScaffold | ComponentApply)", file=sys.stderr)
                return 2
            raw = args.spec if args.spec is not None else sys.stdin.read()
            request = compose_request(
                args.action, args.host_instance_id, json.loads(raw) if raw.strip() else {},
                args.target or "Grasshopper", args.timeout_seconds, args.document_id,
                args.instance_id, args.output_path, args.agent_id, args.conversation_id)
            print(f"runId={field(request, 'runId')}", file=sys.stderr)
            print(json.dumps(client.compose(request), indent=2, ensure_ascii=False))
            return 0
        elif args.verb == "sequence":
            if not args.host_instance_id:
                print("--host-instance-id is required; run list-instances first", file=sys.stderr)
                return 2
            # Steps come in as JSON so the shape stays the wire shape: a flag-per-field CLI
            # would need its own step grammar, and that grammar would drift from the frame.
            raw = args.steps if args.steps is not None else sys.stdin.read()
            steps = json.loads(raw) if raw.strip() else []
            if not isinstance(steps, list):
                print("--steps must be a JSON array of step objects", file=sys.stderr)
                return 2
            request = sequence_request(
                args.host_instance_id, steps, args.on_failure, args.target or "Rhino",
                args.timeout_seconds, args.document_id, args.instance_id,
                args.agent_id, args.conversation_id)
            print(f"runId={field(request, 'runId')}", file=sys.stderr)
            result = client.sequence(request)
            print(json.dumps(result, indent=2, ensure_ascii=False))
            # A failed sequence arrives as a Result, so the exit code has to come from
            # `ok` -- reporting 0 here would make "step 2 blew up" look like success.
            return 0 if field(result, "ok") else 1
        elif args.verb == "get-run":
            print(json.dumps(client.get_run(args.run_id), indent=2, ensure_ascii=False))
        else:
            print(client.cancel_run(args.run_id))
    except RouterError as error:
        # The stable code is the machine-readable part. Never replace it with prose.
        print(json.dumps({"errorCode": error.code, "errorDetail": error.detail}, indent=2), file=sys.stderr)
        return 1
    except (OSError, EOFError) as error:
        # 「没这个管道」与「有但不让你进」要采取的动作完全相反:前者是**名字算错了**
        # (多半该给 --pipe-user),后者是**名字对了、身份不够**(得换成那个账号去跑,
        # 这个参数帮不了你)。塌成同一个码等于把人送去改错的东西。
        denied = isinstance(error, PermissionError)
        print(json.dumps({
            "errorCode": "ControlPipeAccessDenied" if denied else "ControlPipeUnavailable",
            "errorDetail": str(error),
            "hint": ("The name resolved to a real endpoint but this account is not on its ACL. "
                     "Run the client as that account; --pipe-user selects an address, not an identity.")
                    if denied else
                    ("Nothing is listening on that name. Check the router is running, and if it runs "
                     "under another account, name it with --pipe-user."),
        }, indent=2, ensure_ascii=False), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
