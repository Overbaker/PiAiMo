# Optional experience learning

The Cloud host loads this feature only when `AIMO_LEARNING_CONFIG` points to a reviewed JSON
configuration. Start from `learning.example.json`. `projects: []` opts no projects in by
default; users can enable their own project scope through the Experience panel. An explicit
`["*"]` is an administrator policy enabling future runs in all authorized projects.

`mode: shadow` creates candidates without supplying them to normal agent requests. Change
the configuration to `active` for a fresh deployment only after acceptance; an existing
memory volume retains its explicit module mode. Mode changes on an existing volume go
through the versioned module administration interface, never by silently overwriting its
stored configuration. Project policy controls learning, automatic qualification and optional
consolidation independently. The current Cloud adapter keeps each user's memories private
within the project; the generic module also supports project-audience adapters.

The learning directory must be writable by the service account and remain outside releases.
Cloud launches `@aimo/experience-memory/host` as a private Node sidecar. Its environment does
not inherit model credentials. Source access, inference, authorization and vector operations
use callbacks on one private JSONL connection. Pi credentials stay in the existing configured
runtime. The ordinary knowledge service supplies its one worker connection; do not start a
second owner on the same Milvus Lite file.

Foreground streams, delegated workers and review requests share the configured tenant/provider
capacity. Ordinary vector jobs do not consume model slots. A task's terminal result is not
reopened for learning. Outbox writes use the original run transaction with an isolated
savepoint; failed optional capture leaves a repair marker without changing the task outcome.
Only marked captures are repaired automatically, not arbitrary historical conversations.

The public bridge endpoint is `POST /api/v1/projects/{id}/experience` with the existing session,
Origin and CSRF checks. The host derives the personal scope from the authenticated actor and
rejects global module administration methods. Module payload validation remains in the
independent package; the workbench owns only the HTTP envelope.

When stopping, drain the learning sidecar before closing the shared knowledge worker. Keep
the memory SQLite journal, its artifacts, configured backup keys/barriers, and Cloud source/index
journals together. Restoring library content does not rewind usage or replay host operations.
Disabling the configuration on restart removes the hooks; retain data for an explicit later
resume. A rollback must keep the current schema/data or use an explicitly compatible release.

The packager includes the sidecar and provenance, but still requires a clean committed tree
and the previous-release ancestry guard. Development builds and synthetic validation reports
are not production deployment evidence.
