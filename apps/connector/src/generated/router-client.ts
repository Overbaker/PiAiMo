// @ts-nocheck
// GENERATED verbatim source body; edit skills/aimo/scripts/aimo-router-client.ts only.
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Reference client for the AiMo router's first hop — TypeScript port.
 *
 * This is a *runnable reference*, not a snippet: `node aimo-router-client.ts status`
 * against a running router prints its real health frame, and `execute` runs a real
 * skill run and returns the real terminal report.
 *
 * The machine-readable contract this file implements is `AiMo.Router/wire-spec.v3.json`
 * (also available as `AiMo.Router.exe --wire-spec`). A guard test asserts that the verbs
 * and framing here match the ones the router actually accepts, so this file cannot
 * quietly drift away from the server — **or away from `aimo_router_client.py`**, which
 * implements the same contract for a different consumer.
 *
 * Why a second client rather than shelling out to the Python one: the consumer differs.
 * The Python client's output is *text on stdout*, read by a model through a terminal —
 * so it passes through truncation, console encoding and shell quoting. This one is
 * called in-process by a Pi extension, so its output is a *value*. That is not a
 * performance difference: an 8 MiB `capture_viewport` PNG cannot survive the first path
 * and travels intact on this one.
 *
 * Deliberately dependency-free and single-file, for the same reason as the Python one:
 * a client should need nothing but the standard library to talk to the router.
 *
 * Written in erasable-syntax-only TypeScript (no enum / namespace / parameter
 * properties) so it runs under `node --experimental-strip-types` with no build step.
 */

import { createHash } from "node:crypto";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

export const VERSION = 3;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const EXECUTE = "Execute";
export const COMPOSE = "Compose";
export const SEQUENCE = "Sequence";
export const GET_RUN = "GetRun";
export const CANCEL_RUN = "CancelRun";
export const STATUS = "Status";
export const LIST_INSTANCES = "ListInstances";
export const DESCRIBE_CAPABILITIES = "DescribeCapabilities";
export const DESCRIBE_LANE = "DescribeLane";

const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";

export type Json = Record<string, unknown>;

/**
 * The account name the scope is derived from.
 *
 * Python's `getpass.getuser()` returns the first non-empty of LOGNAME, USER, LNAME,
 * USERNAME before falling back to the password database. `os.userInfo().username` does
 * **not** follow that precedence, so using it directly would make the two clients derive
 * different scopes on the same machine — the guard test would catch it, but only after
 * someone spent an afternoon on "the router is not answering".
 *
 * Reproduced here rather than simplified, because the two clients must agree byte for byte.
 */
function currentUserName(): string {
  for (const key of ["LOGNAME", "USER", "LNAME", "USERNAME"]) {
    const value = process.env[key];
    if (value) {
      return value;
    }
  }
  return userInfo().username;
}

/**
 * Lowercase hex of the first 4 bytes of MD5(UTF8(userName)).
 *
 * The scope algorithm lives in ControlPipeNames on the C# side; this is the only thing a
 * client has to reproduce, and it is reproduced here rather than passed in so that a
 * client can find the router without being told where it is.
 *
 * The router computes its half from `Environment.UserName` — the bare account name, with
 * no domain. Pass `userName` when the caller is **not** the account the router runs as.
 */
export function userScope(userName?: string): string {
  const name = userName || currentUserName();
  return createHash("md5").update(name, "utf8").digest("hex").slice(0, 8);
}

export function pipePath(userName?: string): string {
  return "\\\\.\\pipe\\AimoPipe_Router_" + userScope(userName);
}

/**
 * Read a frame field without caring about its case.
 *
 * The server serialises with Newtonsoft's default naming — member names go on the wire
 * verbatim, so the frame carries `V` / `Kind` / `Execution`, not `v` / `kind` / `execution`.
 * The other direction hides this: Newtonsoft binds incoming JSON case-insensitively, so a
 * client that *sends* lowercase works fine and only breaks when it tries to *read* a reply.
 * That asymmetry cost a full end-to-end run — every response looked like `v=undefined`.
 */
export function field(payload: unknown, name: string): unknown {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }
  const record = payload as Json;
  if (name in record) {
    return record[name];
  }
  const lowered = name.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lowered) {
      return record[key];
    }
  }
  return undefined;
}

/** A Router error or invalid response. Preserve the original frame as recovery evidence. */
export class RouterError extends Error {
  code: string;
  detail: string;
  response?: Json;
  constructor(code: string, detail: string, response?: Json) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "RouterError";
    this.code = code;
    this.detail = detail;
    this.response = response;
  }
}

/** The pipe itself could not be used. `code` distinguishes "wrong name" from "wrong identity". */
export class PipeError extends Error {
  code: string;
  hint: string;
  constructor(code: string, detail: string, hint: string) {
    super(detail);
    this.name = "PipeError";
    this.code = code;
    this.hint = hint;
  }
}

// -- framing -----------------------------------------------------------------

function encodeFrame(payload: string): Buffer {
  const body = Buffer.from(payload, "utf8");
  if (body.length > MAX_FRAME_BYTES) {
    throw new RangeError(`frame of ${body.length} bytes exceeds the ${MAX_FRAME_BYTES} byte limit`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/**
 * Read exactly one frame off a socket.
 *
 * A pipe is a byte stream: a frame arriving in pieces is normal, not an error. The
 * 4-byte little-endian length prefix is what makes the boundary exact — the wire format
 * deliberately dropped newline framing because a multi-MB `capture_viewport` payload
 * deadlocked the old "WriteLine + drain" scheme.
 */
function readFrame(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let expected = -1;

    const settleError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", settleError);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
    };
    const onEnd = () => settleError(new Error("router closed the pipe mid-frame"));

    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      received += chunk.length;
      if (expected < 0 && received >= 4) {
        const header = Buffer.concat(chunks);
        expected = header.readUInt32LE(0);
        if (expected > MAX_FRAME_BYTES) {
          settleError(new RangeError(`declared frame length ${expected} is out of range`));
          return;
        }
      }
      if (expected >= 0 && received >= expected + 4) {
        cleanup();
        resolve(Buffer.concat(chunks).subarray(4, expected + 4).toString("utf8"));
      }
    };

    socket.on("data", onData);
    socket.on("error", settleError);
    socket.on("end", onEnd);
    socket.on("close", onEnd);
  });
}

/**
 * `\\.\pipe\...` is a real endpoint with a DACL. The two failures demand opposite actions:
 * "no such pipe" means the **name** was wrong (usually a missing `--pipe-user`); "access
 * denied" means the name was **right** and this account is not on the ACL — no flag can
 * substitute for being that account. Collapsing them into one code sends people to fix
 * the wrong thing.
 */
function classifyPipeError(error: NodeJS.ErrnoException): PipeError {
  const denied = error.code === "EACCES" || error.code === "EPERM";
  return new PipeError(
    denied ? "ControlPipeAccessDenied" : "ControlPipeUnavailable",
    error.message,
    denied
      ? "The name resolved to a real endpoint but this account is not on its ACL. " +
        "Run the client as that account; pipeUser selects an address, not an identity."
      : "Nothing is listening on that name. Check the router is running, and if it runs " +
        "under another account, name it with pipeUser.",
  );
}

/**
 * One request per connection: connect, send one frame, read one frame, close.
 *
 * That is the router's contract, not a simplification. It keeps the server's concurrency
 * accounting exact — a connection's lifetime is a request's lifetime, so there is no such
 * thing as a connected-but-idle slot holding a dispatch seat.
 */
export class RouterClient {
  path: string;
  validatedControlVersion?: number;

  constructor(userName?: string, path?: string) {
    this.path = path || pipePath(userName);
  }

  // -- verbs -----------------------------------------------------------------

  async status(): Promise<Json> {
    return (field(await this.call({ verb: STATUS }), "router") ?? {}) as Json;
  }

  /**
   * Every live Rhino / Grasshopper instance.
   *
   * Call this first. `execute` needs a `hostInstanceId`, and the router will not pick one
   * for you — not even when only one instance is running. That refusal is the whole point:
   * the per-user endpoint it replaces handed your request to an arbitrary process without
   * saying so.
   */
  async listInstances(): Promise<Json[]> {
    return (field(await this.call({ verb: LIST_INSTANCES }), "instances") ?? []) as Json[];
  }

  /**
   * The operations the **router itself** executes, read from its live catalog.
   *
   * These need no host at all — reading a `.gh` file off disk touches neither Rhino nor
   * Grasshopper. They therefore do **not** appear in the plugin-side `describe_capabilities`
   * operation, and that operation's results do not appear here: the registry behind it is
   * per-process, so neither side can speak for the other. Ask both; neither aggregates.
   */
  async describeCapabilities(): Promise<Json> {
    return (field(await this.call({ verb: DESCRIBE_CAPABILITIES }), "capabilities") ?? {}) as Json;
  }

  /**
   * One host lane's catalog (`AiMo.Rhino` or `AiMo.Grasshopper`) with parameter and result schemas, asked of one
   * named instance over the host control plane: no document target, so the Grasshopper lane is describable on its
   * own. A host that predates it answers `HostVersionUnsupported`; the `describe_capabilities` operation remains
   * its compatibility alias there.
   */
  async describeLane(hostInstanceId: string, lane: string): Promise<Json> {
    return (field(await this.call({ verb: DESCRIBE_LANE, describeLane: { hostInstanceId, lane } }), "capabilities") ?? {}) as Json;
  }

  /** Submit a skill run and wait for its single terminal report. */
  async execute(run: Json): Promise<Json> {
    return (field(await this.call({ verb: EXECUTE, execute: { run } }), "execution") ?? {}) as Json;
  }

  async compose(compose: Json): Promise<Json> {
    return (field(await this.call({ verb: COMPOSE, compose }), "composer") ?? {}) as Json;
  }

  /**
   * Run N steps under one admission and get ONE aggregate result back.
   *
   * A failed sequence still comes back as a Result, not an Error: what you need is which
   * step failed and what the earlier ones did, and an Error frame carries only a code and a
   * sentence — the per-step reports would be thrown away. Check `ok` on the returned object.
   */
  async sequence(sequence: Json): Promise<Json> {
    return (field(await this.call({ verb: SEQUENCE, sequence }), "sequence") ?? {}) as Json;
  }

  /**
   * Retrieve a run's state or terminal report after a reconnect.
   *
   * Closing a client pipe does NOT cancel an accepted run — it keeps going to its terminal,
   * its deadline, an explicit CancelRun, or router shutdown. This is how you pick it back up.
   */
  async getRun(runId: string): Promise<Json> {
    return (field(await this.call({ verb: GET_RUN, runId }), "run") ?? {}) as Json;
  }

  /**
   * Ask the router to cancel a run. Accepted is not the same as stopped: a host call
   * already in progress cannot be preempted.
   */
  async cancelRun(runId: string): Promise<string> {
    return (field(await this.call({ verb: CANCEL_RUN, runId }), "code") ?? "") as string;
  }

  // -- transport -------------------------------------------------------------

  /**
   * Key insertion order matches the Python client exactly (`v`, `requestId`, `runId`, then
   * the verb's own fields). The router binds case-insensitively and does not care, but the
   * cross-language guard compares serialised frames — so the order is part of the contract
   * between the two clients even though it is not part of the contract with the server.
   */
  async call(frame: Json): Promise<Json> {
    const { runId, ...rest } = frame;
    const request: Json = {
      v: VERSION,
      requestId: randomUUID(),
      runId: (runId as string | undefined) ?? EMPTY_GUID,
      ...rest,
    };

    const socket = await this.open();
    let raw: string;
    try {
      socket.write(encodeFrame(JSON.stringify(request)));
      raw = await readFrame(socket);
    } finally {
      socket.destroy();
    }

    const response = JSON.parse(raw) as Json;
    if (field(response, "v") !== VERSION) {
      throw new RouterError("InvalidRequest", `router answered with v=${String(field(response, "v"))}`, response);
    }
    if (field(response, "kind") === "Error") {
      const responseId = field(response, "requestId");
      const requestId = field(request, "requestId");
      // An unrelated rejection cannot prove this request was refused before admission.
      if (typeof responseId !== "string" || typeof requestId !== "string" || responseId.toLowerCase() !== requestId.toLowerCase()) {
        throw new RouterError("InvalidResponse", "router Error response does not match the request identity", response);
      }
      throw new RouterError(
        (field(response, "code") as string) || "",
        (field(response, "detail") as string) || "",
        response,
      );
    }
    this.validatedControlVersion = Number(field(response, "v"));
    return response;
  }

  private open(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = connect({ path: this.path });
      const onError = (error: NodeJS.ErrnoException) => {
        socket.destroy();
        reject(classifyPipeError(error));
      };
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve(socket);
      });
    });
  }
}

// -- request builders --------------------------------------------------------

/**
 * The explicit target selector shared by every lane.
 *
 * Selectors are sent *as given*. This client never drops a field it thinks does not belong
 * — e.g. an `instanceId` on a Rhino target. Silently discarding a selector is exactly the
 * failure this protocol was reshaped to remove: the caller named a target, the run went
 * somewhere else, and nothing reported it.
 *
 * When a `TargetHandle` is also present the router requires the two to agree *exactly*;
 * there is no precedence rule, a disagreement is `InvalidTargetHandle`.
 */
export function targetSelector(
  targetKind: string = "Rhino",
  documentId?: string,
  instanceId?: string,
): Json {
  const selector: Json = { kind: targetKind };
  if (documentId) {
    selector[targetKind === "Rhino" ? "rhinoDocumentId" : "documentId"] = documentId;
  }
  if (instanceId) {
    selector["instanceId"] = instanceId;
  }
  return selector;
}

/**
 * `deadlineUtc` without milliseconds.
 *
 * Python emits `%Y-%m-%dT%H:%M:%SZ`; `Date.toISOString()` emits `.mmm` as well. Both parse
 * server-side, but the cross-language guard compares frames, so the extra three digits
 * would read as a drift that is not one. Truncating here is cheaper than teaching the
 * guard to normalise.
 */
function deadlineUtc(timeoutSeconds: number): string {
  return new Date(Date.now() + timeoutSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export interface EnvelopeOptions {
  hostInstanceId: string;
  target: Json;
  scope: string;
  timeoutSeconds: number;
  targetRef?: string;
  agentId: string;
  /**
   * Trace-only. Echoed back on the report for attribution; it never locks, reserves or
   * transfers a target, lease, queue slot or session.
   */
  conversationId: string;
}

/**
 * The fields every `aimo.skill-run/v2` request carries, whatever the lane.
 *
 * `agentId` is not decoration. The host only records a session binding when it is
 * non-empty, and without that binding the `targetHandle` you get back **cannot be resumed**
 * — the handle parses, names a live instance, and still fails. Pass a stable identity for
 * the orchestrator and keep passing the same one.
 *
 * `conversationId` is trace-only: it attributes the run and comes back on the report, and it
 * never locks, reserves or transfers a target, lease, queue slot or session. Two conversations
 * may operate the same target; the document lease and `expectedGeneration` decide, not this.
 */
function envelope(options: EnvelopeOptions): Json {
  const request: Json = {
    schemaVersion: "aimo.skill-run/v2",
    runId: randomUUID(),
    target: options.target,
    scope: options.scope,
    deadlineUtc: deadlineUtc(options.timeoutSeconds),
  };
  // Omit the field entirely rather than send "": `hostInstanceId` is a GUID server-side, and
  // an empty string fails *deserialisation*, so the caller would get a parse error instead of
  // the real answer. Omitted, it arrives as the empty GUID — which is exactly right when
  // `targetRef` carries the instance in its `h=` segment.
  if (options.hostInstanceId) {
    request["hostInstanceId"] = options.hostInstanceId;
  }
  if (options.targetRef) {
    request["targetRef"] = options.targetRef;
  }
  if (options.agentId) {
    request["agentId"] = options.agentId;
  }
  if (options.conversationId) {
    request["conversationId"] = options.conversationId;
  }
  return request;
}

export interface CodeRunOptions {
  hostInstanceId?: string;
  targetKind?: string;
  timeoutSeconds?: number;
  documentId?: string;
  instanceId?: string;
  targetRef?: string;
  scope?: string;
  agentId?: string;
  conversationId?: string;
}

/**
 * A minimal, valid `aimo.skill-run/v2` payload for the code lane.
 *
 * `hostInstanceId` names which Rhino/Grasshopper process runs this; get it from
 * `listInstances()`. It may be omitted **only** when `targetRef` carries a handle, since the
 * handle's `h=` segment already names the instance. `deadlineUtc` is required and must be
 * under 10 minutes out — without it a stuck run would hold one of only 16 active slots forever.
 *
 * `targetRef` is a canonical `TargetHandle` from a previous report. Passing it back makes
 * this a *resume* on the same session and target instead of a fresh session. Keep passing it
 * — and pass `agentId` too, or there is no binding to resume into.
 */
export function codeRun(code: string, options: CodeRunOptions = {}): Json {
  const targetKind = options.targetKind ?? "Rhino";
  const request = envelope({
    hostInstanceId: options.hostInstanceId ?? "",
    target: targetSelector(targetKind, options.documentId, options.instanceId),
    scope: options.scope ?? (targetKind === "Rhino" ? "RhinoDocument" : "GhComponent"),
    timeoutSeconds: options.timeoutSeconds ?? 120,
    targetRef: options.targetRef,
    agentId: options.agentId ?? "",
    conversationId: options.conversationId ?? "",
  });
  request["kind"] = targetKind === "Rhino" ? "CSharpCode" : "GhCode";
  request["fullCode"] = code;
  return request;
}

export interface OperationRunOptions extends CodeRunOptions {
  parameters?: Json;
  expectedGeneration?: number;
  /** Envelope option: keep the inputs of an operation that consumes them. Omitted = keep (the host default). */
  keepInputs?: boolean;
}

/**
 * An `aimo.skill-run/v2` payload for the operation lane.
 *
 * `version` is **exact**: there is no `latest` and no range. An operation that exists at
 * another version fails with `OperationVersionUnsupported` rather than silently running
 * something the caller did not ask for.
 *
 * `expectedGeneration` is required (non-zero) by mutating operations: read it from the
 * previous report's `TargetInfo.TargetGeneration`. It is how the host refuses to apply an
 * edit computed against a document that has since moved on.
 *
 * `keepInputs` is an envelope option, not a parameter: whether an operation that consumes
 * input objects (booleans, extrude, loft, offset, pipe, project, split, sweep) keeps them.
 * Omitted means keep. Send it only to a Router whose status `features` lists
 * `OperationKeepInputs`; an older one refuses the unknown field.
 *
 * `scope` should be declared by the caller — this client stays operation-agnostic. The
 * defaults are only the common case (`describe_capabilities` gives each operation's real
 * target level): a Grasshopper operation usually acts on the *canvas*, not on one component,
 * so it defaults to `GhDocument`.
 */
export function operationRun(name: string, version: string, options: OperationRunOptions = {}): Json {
  const targetKind = options.targetKind ?? "Rhino";
  const request = envelope({
    hostInstanceId: options.hostInstanceId ?? "",
    target: targetSelector(targetKind, options.documentId, options.instanceId),
    scope: options.scope ?? (targetKind === "Rhino" ? "RhinoDocument" : "GhDocument"),
    timeoutSeconds: options.timeoutSeconds ?? 120,
    targetRef: options.targetRef,
    agentId: options.agentId ?? "",
    conversationId: options.conversationId ?? "",
  });
  request["kind"] = "Operation";
  request["operationName"] = name;
  request["operationVersion"] = version;
  // Always present, `{}` when there are none: the router rejects an operation request with
  // no parameters object at all.
  request["parameters"] = options.parameters ?? {};
  if (options.expectedGeneration) {
    request["expectedGeneration"] = options.expectedGeneration;
  }
  if (options.keepInputs !== undefined) {
    request["keepInputs"] = options.keepInputs;
  }
  return request;
}

export interface ComposeOptions {
  targetKind?: string;
  timeoutSeconds?: number;
  documentId?: string;
  instanceId?: string;
  outputPath?: string;
  agentId?: string;
  conversationId?: string;
}

/**
 * A `Compose` payload. `action` is `ComponentScaffold` or `ComponentApply`.
 *
 * `agentId` must be non-empty: composer opens a session per step and the router refuses an
 * empty AgentId before creating one. Unlike `execute`, the compose frame is flat — it does
 * not wrap a run — so the identity has to be carried here.
 */
export function composeRequest(
  action: string,
  hostInstanceId: string,
  spec: Json,
  options: ComposeOptions = {},
): Json {
  const request: Json = {
    runId: randomUUID(),
    hostInstanceId,
    action,
    spec,
    outputPath: options.outputPath ?? "",
    target: targetSelector(options.targetKind ?? "Grasshopper", options.documentId, options.instanceId),
    deadlineUtc: deadlineUtc(options.timeoutSeconds ?? 300),
  };
  if (options.agentId) {
    request["agentId"] = options.agentId;
  }
  if (options.conversationId) {
    request["conversationId"] = options.conversationId;
  }
  return request;
}

export interface SequenceStepOptions {
  operation?: string;
  operationVersion?: string;
  parameters?: Json;
  code?: string;
  expectedGeneration?: number;
  /** Operation steps only: the step's envelope keepInputs (omitted = keep). */
  keepInputs?: boolean;
  description?: string;
}

/**
 * One step. `kind` is `Operation`, `CSharpCode` or `GhCode`.
 *
 * An operation step names an operation and carries no code; a code step carries code and
 * names no operation. The router refuses the mixed shapes before running the first step — a
 * step written wrong that has already changed the document is worse than a request refused
 * whole.
 */
export function sequenceStep(kind: string, options: SequenceStepOptions = {}): Json {
  const step: Json = { kind, description: options.description ?? "" };
  if (kind === "Operation") {
    step["operationName"] = options.operation ?? "";
    step["operationVersion"] = options.operationVersion ?? "";
    step["parameters"] = options.parameters ?? {};
  } else {
    step["fullCode"] = options.code ?? "";
  }
  if (options.expectedGeneration) {
    step["expectedGeneration"] = options.expectedGeneration;
  }
  if (kind === "Operation" && options.keepInputs !== undefined) {
    step["keepInputs"] = options.keepInputs;
  }
  return step;
}

export interface SequenceOptions {
  onFailure?: string;
  targetKind?: string;
  timeoutSeconds?: number;
  documentId?: string;
  instanceId?: string;
  agentId?: string;
  conversationId?: string;
}

/**
 * A `Sequence` payload: one call, N steps, one aggregate result.
 *
 * `onFailure` is `Abort` or `Continue`. `Rollback` is refused with a reason — each step takes
 * its own undo record, so rolling an earlier one back would mean the document-wide undo,
 * which can discard work this sequence never touched.
 *
 * `target` applies to the FIRST step only. Whatever that step lands on becomes the lock for
 * the rest: a later step that hits a different document fails the whole sequence with
 * TargetChanged rather than quietly editing the wrong thing.
 *
 * `deadlineUtc` is one absolute budget for the whole sequence, passed to every step
 * unchanged — there is no per-step allowance.
 */
export function sequenceRequest(
  hostInstanceId: string,
  steps: Json[],
  options: SequenceOptions = {},
): Json {
  const request: Json = {
    runId: randomUUID(),
    hostInstanceId,
    onFailure: options.onFailure ?? "Abort",
    steps,
    target: targetSelector(options.targetKind ?? "Rhino", options.documentId, options.instanceId),
    deadlineUtc: deadlineUtc(options.timeoutSeconds ?? 300),
  };
  if (options.agentId) {
    request["agentId"] = options.agentId;
  }
  if (options.conversationId) {
    request["conversationId"] = options.conversationId;
  }
  return request;
}

/**
 * The target kind a handle states, so `--target` need not repeat it.
 *
 * A handle that disagrees with the selectors is rejected outright — there is no precedence
 * rule — so deriving the kind from it is the only way to be sure the two agree without
 * making the caller type it twice.
 */
export function kindOf(targetRef?: string): string {
  return targetRef && targetRef.startsWith("aimo:gh/") ? "Grasshopper" : "Rhino";
}

// -- CLI ---------------------------------------------------------------------

const VERBS = [
  "status", "execute", "operation", "compose", "sequence",
  "get-run", "cancel-run", "pipe-name", "list-instances",
  "describe-capabilities",
];

interface Args {
  verb: string;
  [flag: string]: string | undefined;
}

/**
 * Minimal flag parser. Kept hand-rolled for the same reason the Python client uses only
 * argparse: a reference client that needs `npm install` to run is not a reference.
 *
 * `--flag value` and `--flag=value` are both accepted. A flag given with no value is an
 * error rather than a silent `true`: every flag here takes one.
 */
function parseArgs(argv: string[]): Args | { error: string } {
  const args: Args = { verb: "" };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      rest.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    if (eq >= 0) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      return { error: `${token} requires a value` };
    }
    args[token.slice(2)] = value;
    i++;
  }
  if (rest.length !== 1) {
    return { error: rest.length === 0 ? "a verb is required" : `unexpected arguments: ${rest.slice(1).join(" ")}` };
  }
  if (!VERBS.includes(rest[0])) {
    return { error: `unknown verb ${rest[0]}; choose from ${VERBS.join(", ")}` };
  }
  args.verb = rest[0];
  return args;
}

function readStdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function emit(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs(argv);
  if ("error" in parsed) {
    process.stderr.write(parsed.error + "\n");
    return 2;
  }
  const args = parsed;
  const pipeUser = args["pipe-user"];
  const agentId = args["agent-id"] ?? "";
  const timeoutSeconds = Number(args["timeout-seconds"] ?? 120);

  // 显式给了却是空的,不能当作"没给"。两种空值各有各的错法,都无声:
  // `""` 会回落成当前账号(调用方点了名却连去自己那里);`"   "` 直接拿三个空格算出一个
  // 谁也不在监听的作用域。
  // **这条检查必须排在所有 verb 分支之前** —— `pipe-name` 会提前 return,
  // 放在它后面等于对最常用来自查的那条路径不设防。
  if (pipeUser !== undefined && !pipeUser.trim()) {
    process.stderr.write(
      "--pipe-user was given but is empty. Omit it to use the account running this client, " +
      "or name the account the router runs under; an empty value cannot mean either.\n");
    return 2;
  }

  // 域前缀会被原样喂进 MD5,算出一个谁也不在监听的作用域 —— 又一种无声的走错门。
  // 宿主那半边取的是 `Environment.UserName`,它本来就不带域。
  if (pipeUser && (pipeUser.includes("\\") || pipeUser.includes("/") || pipeUser.includes("@"))) {
    const bare = pipeUser.replace(/\//g, "\\").split("\\").pop()!.split("@")[0];
    process.stderr.write(
      `--pipe-user must be the bare account name, without a domain: got '${pipeUser}', ` +
      `did you mean '${bare}'? The router derives its half from Environment.UserName, which ` +
      "carries no domain; a qualified name hashes to a scope nothing is listening on.\n");
    return 2;
  }

  if (args.verb === "pipe-name") {
    process.stdout.write(pipePath(pipeUser) + "\n");
    return 0;
  }

  // Only the session-creating verbs need an agent identity; status/list-instances/get-run
  // never bind a session. Refuse here rather than send a request the router will reject —
  // the caller learns which of its own arguments is missing.
  if (["execute", "operation", "compose"].includes(args.verb) && !agentId.trim()) {
    process.stderr.write(
      "--agent-id is required: the router rejects an empty AgentId before creating a session, " +
      "because such a session cannot be bound and its handle could never resume\n");
    return 2;
  }

  const client = new RouterClient(pipeUser);
  try {
    if (args.verb === "status") {
      emit(await client.status());
    } else if (args.verb === "list-instances") {
      emit(await client.listInstances());
    } else if (args.verb === "describe-capabilities") {
      emit(await client.describeCapabilities());
    } else if (args.verb === "execute" || args.verb === "operation") {
      // A handle already names the instance in its `h=` segment, so it stands in for
      // --host-instance-id. Refuse here rather than send a request the router will reject.
      // `--scope Host` addresses no host at all: those operations run inside the router.
      // Demanding an instance there would make them unreachable exactly when they are most
      // useful — with nothing running. Only the operation lane can be targetless: the code
      // lane always compiles against a live host's reference set.
      const targetless = args.verb === "operation" && args["scope"] === "Host";
      if (!targetless && !args["host-instance-id"] && !args["target-ref"]) {
        process.stderr.write("--host-instance-id is required (or --target-ref); run list-instances first\n");
        return 2;
      }
      const kind = args["target"] ?? kindOf(args["target-ref"]);
      const shared = {
        hostInstanceId: args["host-instance-id"] ?? "",
        targetKind: kind,
        timeoutSeconds,
        documentId: args["document-id"],
        instanceId: args["instance-id"],
        targetRef: args["target-ref"],
        scope: args["scope"],
        agentId,
        conversationId: args["conversation-id"] ?? "",
      };
      let run: Json;
      if (args.verb === "execute") {
        run = codeRun(args["code"] ?? readStdin(), shared);
      } else {
        if (!args["operation"] || !args["operation-version"]) {
          process.stderr.write("--operation and --operation-version are both required\n");
          return 2;
        }
        const raw = args["parameters"] ?? readStdin();
        run = operationRun(args["operation"], args["operation-version"], {
          ...shared,
          parameters: raw.trim() ? (JSON.parse(raw) as Json) : {},
          expectedGeneration: Number(args["expected-generation"] ?? 0),
        });
      }
      process.stderr.write(`runId=${String(field(run, "runId"))}\n`);
      const report = await client.execute(run);
      emit(report);
      return field(report, "success") ? 0 : 1;
    } else if (args.verb === "compose") {
      if (!args["host-instance-id"]) {
        process.stderr.write("--host-instance-id is required; run list-instances first\n");
        return 2;
      }
      if (!args["action"]) {
        process.stderr.write("--action is required (ComponentScaffold | ComponentApply)\n");
        return 2;
      }
      const raw = args["spec"] ?? readStdin();
      const request = composeRequest(
        args["action"], args["host-instance-id"], raw.trim() ? (JSON.parse(raw) as Json) : {},
        {
          targetKind: args["target"] ?? "Grasshopper",
          timeoutSeconds,
          documentId: args["document-id"],
          instanceId: args["instance-id"],
          outputPath: args["output-path"] ?? "",
          agentId,
          conversationId: args["conversation-id"] ?? "",
        });
      process.stderr.write(`runId=${String(field(request, "runId"))}\n`);
      emit(await client.compose(request));
      return 0;
    } else if (args.verb === "sequence") {
      if (!args["host-instance-id"]) {
        process.stderr.write("--host-instance-id is required; run list-instances first\n");
        return 2;
      }
      // Steps come in as JSON so the shape stays the wire shape: a flag-per-field CLI would
      // need its own step grammar, and that grammar would drift from the frame.
      const rawSteps = args["steps"] ?? readStdin();
      const steps = rawSteps.trim() ? (JSON.parse(rawSteps) as Json[]) : [];
      if (!Array.isArray(steps)) {
        process.stderr.write("--steps must be a JSON array of step objects\n");
        return 2;
      }
      const request = sequenceRequest(args["host-instance-id"], steps, {
        onFailure: args["on-failure"] ?? "Abort",
        targetKind: args["target"] ?? "Rhino",
        timeoutSeconds,
        documentId: args["document-id"],
        instanceId: args["instance-id"],
        agentId,
        conversationId: args["conversation-id"] ?? "",
      });
      process.stderr.write(`runId=${String(field(request, "runId"))}\n`);
      const result = await client.sequence(request);
      emit(result);
      // A failed sequence arrives as a Result, so the exit code has to come from `ok` —
      // reporting 0 here would make "step 2 blew up" look like success.
      return field(result, "ok") ? 0 : 1;
    } else if (args.verb === "get-run") {
      if (!args["run-id"]) {
        process.stderr.write("--run-id is required\n");
        return 2;
      }
      emit(await client.getRun(args["run-id"]));
    } else {
      if (!args["run-id"]) {
        process.stderr.write("--run-id is required\n");
        return 2;
      }
      process.stdout.write(await client.cancelRun(args["run-id"]) + "\n");
    }
  } catch (error) {
    // The stable code is the machine-readable part. Never replace it with prose.
    if (error instanceof RouterError) {
      process.stderr.write(JSON.stringify({ errorCode: error.code, errorDetail: error.detail }, null, 2) + "\n");
      return 1;
    }
    if (error instanceof PipeError) {
      process.stderr.write(JSON.stringify(
        { errorCode: error.code, errorDetail: error.message, hint: error.hint }, null, 2) + "\n");
      return 2;
    }
    throw error;
  }
  return 0;
}

// `import.meta.main` is not available on every supported Node, so compare paths instead.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().then((code) => process.exit(code));
}
