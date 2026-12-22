# AiMo agent orchestrator

An independent single-queue child-session runtime. `@aimo/agent-orchestrator/core` has no Pi or Cloud imports; `@aimo/agent-orchestrator/pi` accepts a caller-owned Pi 1.3 ModelRuntime and a task-scoped environment. The Cloud adapter supplies durable records, project authorization, published methods and immutable candidate artifacts.

pi-subagents 0.19.0 source and test adaptations are recorded in `vendor/SOURCE-MANIFEST.json`; its MIT notice is included. The upstream TUI, workflow host, scheduling, ambient skill discovery and worktree machinery are not imported.

```sh
npm run build -w @aimo/agent-orchestrator
npm test -w @aimo/agent-orchestrator
node scripts/check-agent-orchestrator.mjs
```

The test provider is explicitly scripted. Real-model verification uses `scripts/verify-subagent-runtime.ts` with an explicitly authorized Pi configuration directory, creates isolated run data, and retains model identities and overlapping client execution intervals. It does not execute Rhino/GH.

Task submission is idempotent within an owning run. A batch validates before any child launches; physical launch occurs after synchronous receipt transactions commit. Cancellation records the logical result promptly but holds physical capacity until the runner settles. Startup interrupts unfinished task records without restarting model requests. Skill hints select initial context; published methods/resources remain readable as needed. Requested model identities are exact, with explicit aliases and no parent-model fallback.

Pi can echo the selected model id in assistant messages. Matching echoes remain `unverified`; they are not independent provider response evidence. A caller may supply `observeResponseModel` backed by trustworthy response metadata. Missing evidence does not prevent successful execution or usage accounting; contradictory identity still fails the task. The strict live verification script requires independent matching evidence and therefore does not pass with the default echo-only adapters.

Cloud configuration and known model availability are documented in `deploy/workbench/MULTI-AGENT.md`.
