# Local Chromium smoke-test environment

## Oracle Linux ARM64 acceptance, 2026-09-05

The current Oracle checkout is `/path/to/Project/aimo skill`, with Node `v22.22.2` on `aarch64`. The locked Playwright version uses Chromium headless shell revision `1243`, browser version `153.0.8010.12`. Its exact Linux ARM64 executable is installed in the standard user cache:

```text
/path/to/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux-arm64/chrome-headless-shell
```

No `AIMO_BROWSER_OPTIONS`, custom library paths, or legacy launch-options file were required for the Oracle run. The existing `playwright.config.ts` automatically used the matching cached browser, an isolated context, locale `zh-CN`, and the real local Cloud HTTP server on `127.0.0.1:38173`.

The six workflow cases and four desktop/PDF cases passed through the single bounded verification slot. `workflows.spec.ts` and `workbench.spec.ts` were removed with the legacy shell (canvas-centered workbench task 9.9); the canvas suites `tests/e2e/design-canvas*.spec.ts` replace them. The historical batches were:

```bash
bash scripts/verify-workbench.sh npm run test:e2e -- tests/e2e/workflows.spec.ts --grep 'drawing2d|list arrives'
bash scripts/verify-workbench.sh npm run test:e2e -- tests/e2e/workflows.spec.ts --grep 'board conflict|immutable iterations'
bash scripts/verify-workbench.sh npm run test:e2e -- tests/e2e/workflows.spec.ts --grep 'unknown format|artifact source task'
bash scripts/verify-workbench.sh npm run test:e2e -- tests/e2e/workbench.spec.ts
```

The acceptance run used separate `--output` directories under `.aimo-build/oracle-web-*-results` so later batches did not remove earlier results. Each `.last-run.json` reports `passed`. Logs and limitations are documented in `apps/web/ROUND2-WEB.md`. The model remains an explicit test fixture, while its persisted history now uses the real Pi `SessionManager` and production transcript projection; no supplier model or Windows execution is claimed by these browser cases.

## Historical Debian 12 x86-64 setup

The following paths belong to the earlier controller and are not the Oracle configuration.

This Debian 12 controller had no apt package lists and was missing the shared libraries required by the already downloaded Playwright headless shell. Dependencies were downloaded from signed Debian bookworm/bookworm-security metadata and unpacked with `dpkg-deb -x` into the ignored `.aimo-build/browser-libs/` directory. No system package installation, global apt configuration, global fonts, services, or existing browser profiles were changed.

The local apt configuration is `.aimo-build/browser-libs/apt/apt.conf`. It redirects apt lists/cache/logs/source files into that directory and disables global apt config parts/hooks. `packages.json` records the 23 downloaded library/data/font package versions; `debs/` retains the archives. The extracted root also contains the local Noto CJK fonts and Fontconfig tools.

The ready-to-use launch configuration is:

```text
/path/to/aimo/.aimo-build/browser-libs/launch-options.json
```

It points to:

```text
executablePath=~/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell
LD_LIBRARY_PATH=/path/to/aimo/.aimo-build/browser-libs/root/usr/lib/x86_64-linux-gnu:/path/to/aimo/.aimo-build/browser-libs/root/lib/x86_64-linux-gnu
FONTCONFIG_FILE=/path/to/aimo/.aimo-build/browser-libs/fonts.conf
XDG_CACHE_HOME=/path/to/aimo/.aimo-build/browser-libs/xdg-cache
TMPDIR=/path/to/aimo/.aimo-build/browser-libs/tmp
```

Set these only for the smoke-test process/Chromium child. In a test, merge `launchOptions.env` into the child environment rather than dropping the existing process environment:

```ts
const launchOptions = JSON.parse(readFileSync(localLaunchOptionsPath, 'utf8'));
const browser = await chromium.launch({
  ...launchOptions,
  env: { ...process.env, ...launchOptions.env },
});
```

Launching the Node test process with the listed `TMPDIR` also keeps Playwright's temporary profile directory local. The configuration uses a fresh browser/context, not an attached or persistent user profile. Use `locale: 'zh-CN'` for the Chinese interface.

Validation completed with `ldd` showing no missing libraries and a real Playwright `about:blank` page populated with Chinese text. Browser version was `153.0.8010.12`; DevTools `CSS.getPlatformFontsForNode` reported `Noto Sans CJK SC` / `NotoSansCJKsc-Regular` for all 20 rendered glyphs. Exact results are in `.aimo-build/browser-libs/smoke-result.json` and `.aimo-build/browser-libs/ldd.txt`. This checks browser/font startup only; application behavior is tested separately by the workbench smoke test.

## Durable browser harness (2026-10-13)

Build from this short-lived worktree before running the browser suite:

```bash
npm run build
npm run build:skills
(cd apps/web && node build.mjs)
AIMO_E2E_DESIGN_WORKFLOWS=1 AIMO_E2E_PORT=38285 npx playwright test
```

The server now starts `startCloudDurable` with temporary extension settings, test gate records and Pi's `fauxProvider`, configured separately for all Durable model roles. Parent prompts must carry an explicit `[E2E:...]` marker; parameter fixture titles carry `[E2E:program]`. It runs the real Cloud HTTP, SQLite, Durable tools, host authorization, execution ledger, receipt handling and projector. The fixture environment is the cloud tests' `NodeExecutionEnv`, scoped to a temporary conversation directory; no Docker, native Windows host, .NET or real model is required. Generated PNGs and native parameter/unknown-result journeys use offline Connector protocol replays. GH archive inspection continues to use the recorded reader output.

`AIMO_E2E_DESIGN_WORKFLOWS=1` selects the test-only `design-workflows` authoring marker in the default project profile. It supplies no execution tasks or tools. Workflow supervisor/run-control journeys are `test.fixme` pending `aimo-durable-sole-runtime` phase 6 tasks 7.1–7.3. Knowledge, experience, advisory and workers packages are installed with test gate records; tests select optional features in their project/conversation profiles as needed. The experience library scenario explicitly selects its memory extensions. Production gate acceptance is not claimed by these records.

Canvas scope is read-only. Native replay setup obtains scope through actual `aimo_scope` proposals and revision-bound `aimo_ask` answers. Tests do not use the retired working-set mutation route or legacy todo/recovery callbacks. The two direct cloud-upload tests explicitly disable local staging in their isolated browser context; local-draft suites keep the default staging behavior.

Run only one Playwright process at a time. `playwright.config.ts` retains one worker. The isolated local-device fixture remains opt-in with its existing config; fake Tripo remains opt-in with `AIMO_E2E_HYBRID_TRIPO=1`, and the historical local-draft baseline measurement remains opt-in.

The scripted provider yields to I/O between turns and folds Pi’s incremental system sections with its existing transcript helper. Model-input metadata/image hashes and actual live-state signals are recorded under `.aimo-build/e2e-model-inputs` and `.aimo-build/e2e-model-live` for fixture verification. These are test artifacts. Compact choice cards retain their question prompt; at 800×600, native reconciliation is answered through the canvas task drawer to avoid the floating dock covering the card action.
