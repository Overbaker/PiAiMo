# Multi-agent and project knowledge configuration

These are configuration templates, not changes applied to the running service. Enable worker tools with `AIMO_WORKER_CONFIG=/etc/aimo/workers.json` and knowledge with `AIMO_KNOWLEDGE_CONFIG=/etc/aimo/knowledge.json`. Omit either setting to leave that capability disabled. Credentials remain in the existing Pi configuration; none belong in these files.

`workers.example.json` (revision `worker-models-20260923-gpt6-opus55`) encodes the user's code preference: GPT-6 Sol for code and GPT-6 Luna for routine work, both with max thinking, and allows Claude Opus 5.5 (alias `opus-5.5`). Its `limits` are concurrency limits only; token limits were removed on 2026-09-24 and old `runTokens`/`hardRunTokens`/`reservationTokens` fields are ignored with a one-time `worker_configuration_deprecated` notice. It also allows DeepSeek V4.1 Flash through OpenRouter, with alias `deepseek-4.1` and exact model reference `{ "provider": "openrouter", "id": "deepseek/deepseek-v4.1-flash" }`. The [OpenRouter model page](https://openrouter.ai/deepseek/deepseek-v4.1-flash) confirms this ID, text/image inputs and tool calling (checked 2026-09-15). This catalog check is not live inference acceptance.

### Enable OpenRouter DeepSeek V4.1 Flash

1. Merge the `providers.openrouter` entry from `pi-models.openrouter.example.json` into the service owner's `$AIMO_PI_CONFIG_DIR/models.json`. Preserve existing providers, OpenRouter models and auth configuration. Pi 1.3.0's bundled catalog does not contain this new ID; AiMo loads its catalog offline, so the worker allowlist alone is insufficient.
2. Provision OpenRouter auth in the existing Pi `auth.json`, or supply `OPENROUTER_API_KEY` to the Cloud service environment. The model fragment contains no credentials. Its zero price fields deliberately leave worker cost unknown, because OpenRouter routing prices vary; `maxTokens: 8192` is a local output cap, not the model's advertised maximum.
3. Merge the OpenRouter allowed model, `deepseek-4.1` alias and `responseModelRules` entry from `workers.example.json` into the configured worker file, and update its revision. Restart Cloud to reload configuration.
4. Select the model in the Web worker picker, or delegate a task with `model: "deepseek-4.1"` (the explicit provider/id object also works). Existing code/routine defaults remain in effect unless a task or run selects DeepSeek. Thinking uses the existing run/worker settings.

OpenRouter workers use Pi's built-in Chat Completions transport. The response observer reads the actual SSE `model` field without inventing aliases; missing response metadata remains `unverified`. Structured worker results use the existing result tool and schema validation, so they do not require OpenRouter `response_format` support.

### Runtime behavior

The existing optional pi-antigravity 0.7.1 adapter can be loaded alongside the parent provider when it appears in the configured worker set. Its source entrypoint, global tools and UI are not loaded. The parent's selected model is unchanged. Run-level model selection in the Web can lock a single worker model or narrow the allowed set; each task can specify a model within that policy. Selecting multiple candidates does not override all purpose presets with the first model.

All ready independent tasks in a batch share one admission queue, default four per run. The UI distinguishes queue time, model invocation time and termination, and shows each requested/observed model. Usage cost is the SDK's pricing estimate; unknown pricing stays unknown. Existing parent/model and host evidence limits still apply.

Pi's `message.model` may echo the selected request id. This alone does not verify the provider's actual response identity. Workers may complete with `unverified` identity; the UI says so, and usage is still recorded. The optional caller-owned response observer requires independent evidence. No model switch or additional execution restriction is implied by missing response metadata.

`responseModelRules` explicitly enables bounded, per-request SSE response observation for listed providers. It accepts only a provider id and optional raw-response-id to configured-id aliases; URLs, headers, fetch implementations and credentials are not configuration fields. The example enables `openai-codex` and records its current exact `gpt-5.6-sol` response id. It does not enable antigravity 0.7.1 because that adapter does not expose Pi's per-request fetch/response hooks; Gemini workers therefore remain honestly `unverified` until the adapter supplies independent response metadata. Enabling a rule selects SSE only for those worker requests and does not alter the parent transport.

For knowledge, provision Python 3.12, the locked dependency subset and the exact embedding weights before enabling the service. See services/knowledge/README.md. Allow the Cloud service account only the needed Python executable, code directory and knowledge data/cache directories. A single knowledge process owns the Lite file; neither vectors nor models are installed into AiMoOutput.

The Web artifact detail's “加入项目知识库” action authorizes indexing that source. By default agents cannot publish arbitrary knowledge: `agentIngestProjects` must explicitly enable their project, and child sources must also be delegated. Search/read are project-scoped. Text parsing, embedding and upsert run in normal background jobs, not LLM agent slots. Existing source artifacts remain authoritative and are not removed by “移出知识库”.

Back up the Cloud Store/manifest and source artifacts consistently. Knowledge vectors may be rebuilt; preserve the exact embedding/chunker profile and active source generations. Before rollback, stop new run/index admission and stop the worker; keep source files and job records. Do not restore a pre-feature service over incompatible active records without checking its producer/consumer validators.
