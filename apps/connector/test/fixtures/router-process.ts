// A separate OS process that speaks the real v3 frame protocol on a local socket.
// It stands in for the Router so a test can SIGKILL and restart it; it is not a host.
//   argv: <socketPath> <startedUtc> <mode> <executionLog>
//   mode (comma separated): drop-reply  – run the execution, then close the connection unanswered
//                           evict       – GetRun reports RunNotFound (retention evicted the run)
//                           hold        – never answer an execution (a process killed mid-run)
import { appendFileSync, rmSync } from 'node:fs';
import { LocalRouterFixture } from '../round2-support.js';
import { success } from '../helpers.js';

const [path, startedUtc, mode = '', log] = process.argv.slice(2);
if (!path || !startedUtc || !log) throw new Error('Usage: router-process <socket> <startedUtc> <mode> <log>');
const modes = new Set(mode.split(',').filter(Boolean));
rmSync(path, { force: true }); // A killed predecessor leaves its socket file behind.
const wire = new LocalRouterFixture(path);
wire.startedUtc = startedUtc;
const executed = new Set<string>();
const record = (runId: string) => { executed.add(runId); appendFileSync(log, JSON.stringify({ pid: process.pid, startedUtc, runId }) + '\n'); };
if (modes.has('hold')) {
  // The first real execution is recorded when it arrives, then never answered.
  wire.executionGate = new Promise(() => undefined);
  void wire.executionReceived.promise.then(frame => record(String((frame.execute as { run: { runId: string } }).run.runId)));
}
wire.resultFactory = (_verb, request) => {
  record(String(request.runId));
  if (modes.has('drop-reply')) throw new Error('reply lost after execution');
  return undefined as never; // The fixture's default single-call success report.
};
wire.queryFactory = runId => modes.has('evict') || !executed.has(runId) ? null : { RunId: runId, State: 'Terminal', Report: success(runId) };
await wire.start();
process.send?.({ ready: true, pid: process.pid });
process.on('message', () => undefined);
