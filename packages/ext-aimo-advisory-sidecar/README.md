# advisory-sidecar

Optional Durable extension combining enumerated advice, visual review and a waivable completion gate. Host writes, authorization, questions and scope decisions remain parent/user actions through the core tools. No hook or section makes a model call.

The existing extension settings/profile/gate-record mechanism installs and selects `@aimo/ext-aimo-advisory-sidecar@0.1.0` with exported `manifest` (`advisory-sidecar`, order 40, dependency `aimo-core`). Do not add it to core default profiles. Generate and approve the existing fixture/configuration gate record before selecting it; this package does not manufacture approval records. The package exports document definitions for upgrade checks.

`aimo_review` actions:

- `decision`: `{gate, state, options, fallback, threshold?, timeoutMs?}` queues bounded enum advice (16384 input characters, 2–16 options). Defaults: confidence 0.85, timeout 1500 ms. Only the configured `classifier` role is used. Native classifier models use `api.models.classify`; chat models use `api.models.completeSimple` and must answer exactly `{option, confidence}`. Unavailable/disabled roles, malformed answers, low confidence and timeouts return the declared fallback in the trace. Advice remains a suggestion, never an automatic host/user action.
- `review`: `{obligationId, producingExecution, targetRef, evidence: [{artifactId, version}], criteria, required?, threshold?, timeoutMs?}` binds a required (default) obligation to the current advisory plan revision, receipt-backed evidence ids, target incarnation and producing execution. The background task reads only authorized preview images and calls the configured `visualReview` role. A fallback is `unknown`, never `pass`.
- `plan`: `{expectedRevision}` advances the advisory plan revision when the parent replans. Existing verdicts and waivers become stale. This extension owns the review plan document; core has no plan protocol.
- `read`: returns the plan, obligations and advisory traces.

Requests create conversation-owned tasks with `background: true`, atomically with their idempotency record keyed by the tool call. Background work is excluded from ordinary idle waits; it does not block admission or preparation. Outcomes update only their own request; late old tasks cannot overwrite a newer obligation.

The extension wraps `aimo_complete`. The core codemode dispatcher also applies selected extensions' `wrapTool` wrappers to its inner registrations. Completion reads committed verdicts and checks document revisions again in the delivery commit. It never synchronously waits for a model. A required unknown/fail/stale obligation returns `review_required` with ids and a repair/waiver instruction. Waive through `aimo_complete({summary, deliverables, waive: [{obligationId, reason}]})`, or the authenticated web review controls. Waivers record the actor, reason, time and basis; new reviews clear prior waivers. Parent waivers are stripped before calling the L0 delivery service. Other L0 delivery checks still apply.

Model requests persist `{role, provider, id, configRevision}` with evidence ids/base revision in the advisory document. The cloud factory passes optional resolved role hints to preserve model type, thinking level and context overrides; each request freezes matching hints with its input. A missing configured role has no implicit replacement.

Build: `npm run build`. Tests: `npx tsx --test --test-concurrency=1 test/*.test.ts`.
