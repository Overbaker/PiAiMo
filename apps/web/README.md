# @aimo/web

AiMo opens the design canvas by default. No `canvas=workspace` URL switch is required. The Cloud production entry enables the corresponding design-workflow and task-area APIs; deploy Web and Cloud together.

The project workspace contains task areas, files and model previews, workflow instances, object properties, and task status. Explicit task inputs are separate from visual selection. Uploads belong to the task area that opened the file picker and do not automatically become task inputs. Ctrl/Cmd+S and the header save button flush canvas edits.

Workflow search and resource links use authorized identities and exact versions. Repeated subworkflow instances retain separate paths. Source viewing reuses Monaco; PDF and GLB viewing reuse PDF.js and Three.js. Native GH/CAD authoring remains in the corresponding software. An unavailable host operation must remain unavailable rather than report simulated success.

The previous product interface is being removed, not retained as a user-facing fallback. Its source remains in Git history. Current cleanup and acceptance status lives in the [canvas handoff](../../openspec/changes/aimo-canvas-centered-workbench/HANDOFF.md) and [workflow tasks](../../openspec/changes/aimo-design-workflow-contracts/tasks.md). Product-interface replacement does not discard design artifact versions or accepted execution identities.

## Build and local development

```sh
npm run build -w @aimo/contracts
npm run build -w @aimo/web
AIMO_CLOUD_URL=http://127.0.0.1:3000 npm run dev -w @aimo/web
```

Open `http://127.0.0.1:4173`. `AIMO_WEB_PORT` changes the listener. The development server serves built files and proxies API, event and Connector traffic to `AIMO_CLOUD_URL`. Set the Cloud public URL to the browser origin for CSRF checks, or serve `apps/web/dist` using `AIMO_WEB_ROOT` in Cloud. Production uses one HTTPS origin for static files and API traffic.

Accounts are administrator-provisioned. Login uses a same-origin HttpOnly cookie; writes include the CSRF association. File tickets are restricted to authorized same-origin content/upload routes. The frontend contains no Pi credentials, Router protocol client, device secret or local filesystem access.

## Validation

```sh
npm run build -w @aimo/web
npm run test -w @aimo/web
AIMO_E2E_DESIGN_WORKFLOWS=1 npx playwright test tests/e2e/design-canvas.spec.ts tests/e2e/design-canvas-performance.spec.ts
```

The E2E variable enables the domain APIs in the test server; it is not a production UI fallback switch. Browser tests cover actual Web/Cloud HTTP interactions with bounded host/provider fixtures. They do not establish real Rhino/GH or provider acceptance. See OpenSpec for remaining native, usability and release gates.

Package releases from committed source using the [release procedure](../../deploy/workbench/README.md); do not deploy arbitrary working-tree `dist` files. Source-only history replaces old UI support, while accepted-task recovery, authorization and content integrity remain required.
