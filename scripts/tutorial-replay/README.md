# Canvas loop overview and optional DOM walkthrough

The first nonblank starter card on the homepage opens `canvas-loop-tutorial.tsx`: a static React overview with all four numbered stages visible on one desktop canvas. Adjacent explanations describe brief/result → capture/annotation → anchors/constraints → revision, with a return arrow completing the loop. It reuses the scenario's geometry images and presents the relationships as a readable diagram; it is not a recording or a live project. There is no timer, animated cursor, required progression, or recording fetch in the default view. Mobile keeps the four stages in a scrollable reading order.

The optional “See actual interactions” button opens the React-controlled HTML replay of the actual released AiMo Web in **presentation view** (`present`). Closing it returns to the overview. The replay reconstructs DOM changes, form values and pointer actions. It is not a video.

React presents five chapters: workspace/connection, initial result, capture/annotation, anchors, and revision. Each starts before its first interaction. Next moves directly to the next chapter; no action completion is required. A short summary explains the workflow, and optional chapter playback shows the complete sequence with synchronized, non-interactive captions (72 seconds in total). The camera follows relevant controls and results. Basic input/send clicks have no compulsory coaching. Right-click and capture entry points retain a small contextual marker. The optional Action details toggle reveals the individual operations and their slower demos. The underlying replay is inert: viewers cannot send product requests or modify a project. The original starter action remains an explicit button in the dialog.

The underlying capture still preserves all actions: right-click to create a task area and connect → input → generate once → show the default capture button and paste a rich Rhino capture with Ctrl+V → open and annotate → expand an anchor and constrain a new reference → send one revision request. Timed bilingual cues explain selected objects, saved camera/view metadata, persistent targets and requirements, and unverified/review states. The two constraint dialogs explicitly select **Persistent**. Devices, Rhino and model output are local fixtures; the product's canvas, pairing, document scope, annotation, upload and constraint UI remain unchanged.

## Reproduce from the canonical checkout

```sh
node scripts/tutorial-replay/prepare.mjs
node --import tsx scripts/tutorial-replay/server.mjs
# In another terminal:
node --import tsx scripts/tutorial-replay/capture.mjs
node scripts/tutorial-replay/pack.mjs
npm run build -w @aimo/web
node scripts/tutorial-replay/standalone.mjs
# With the built homepage served locally on port 38943:
node --import tsx scripts/tutorial-replay/check.mjs
node --import tsx scripts/tutorial-replay/check.mjs --offline
```

`prepare.mjs` exports the installed release's `SOURCE.json` commit into `.aimo-build/tutorial-replay/source` and reuses its Web build/dependencies. This is a disposable capture snapshot, not another development branch. The service listens only on `127.0.0.1:38942` and uses a disposable local identity. No production account, project, model provider or Windows host is used.

The rrweb recorder is invoked only by the capture script, after login. `pack.mjs` removes script content and live links, packages image resources, and rejects remaining live blob/API URLs. The shipped replay is `/tutorials/canvas-loop.dom.json` plus its image assets. Recording code is never invoked on the user's page. The replay package is loaded only when the dialog opens.

`standalone.mjs` bundles the same React component, DOM recording, CSS and image assets into `.aimo-build/tutorial-replay/preview/aimo-canvas-replay.html`. It can be downloaded and opened directly without a server. Its explicit start-design button opens AiMo.

The player uses real DOM reconstruction (`useVirtualDom: false`); virtual reconstruction did not reliably retain image additions during seek. Each manual seek or demo starts from a fresh player and cloned events so old portal menus cannot survive backward navigation. Clips pause in place without an additional seek. Entry animations are disabled inside the replay so seeking cannot freeze chrome at its hidden initial keyframe. Scene state and pointer movement still follow recorded events. Portal-mounted viewport elements are observed after mounting so target positions remain correct in desktop and mobile dialogs. The default camera zooms to the current target; the full canvas is a separate overview.

Re-record after changing the depicted interactions. Publish through the normal committed-source / previous-release guard; do not deploy an older checkout over a newer release just to add the tutorial.

The capture writes to the browser clipboard and presses an actual Control+V key chord; it does not dispatch a synthetic paste event. The Web capture button is shown as the direct-placement alternative, not misrepresented as a clipboard action. Capture evidence asserts exactly one capture card, two selected objects, one design submission after saving both constraints, and exactly two total design rounds (initial + revision). Constraint creation itself adds no design run.

The optional detail view resolves named capture cues in `apps/web/src/ui/landing/tutorial-steps.ts`. Optional action demos play at normal speed for at most four seconds and stop on the result. Demos that open a panel or annotate an image follow that context so it stays visible. Navigation cancels any previous clip. `apps/web/test/tutorial-steps.test.ts` checks clip bounds, first-operation defaults and camera geometry; `check.mjs` delegates to `visual-check.mjs`, which captures all 21 operations and verifies real target bounds, non-overlapping markers, ordered progression, demo completion/cancellation, visible mobile navigation and no write requests. Updating these step definitions does not require re-recording the whole walkthrough.


## Narration and pacing

`tutorial-narration.ts` plans captions against source timestamps before playback. Each beat specifies its wall-clock reading time and relevant DOM targets. The player changes speed at beat boundaries without seeking, pausing for confirmation, or removing recorded actions. A caption below the canvas changes with the action; it has no pointer events and cannot obscure controls. Navigation remains available during playback.

| Chapter | Meaning explained | Planned playback |
| --- | --- | --- |
| Workspace | Right-click creation, machine, Rhino document | 4 + 4 + 4 = 12 s |
| Initial result | Design brief, retained result | 5 + 3 = 8 s |
| Capture | Capture entry, clipboard paste, objects, view, annotation | 4 + 4 + 5 + 5 + 8 = 26 s |
| Anchors | Persistent requirement, target/state, new reference without generation | 6 + 6 + 6 = 18 s |
| Revision | Combined brief/annotations/constraints, second result | 5 + 3 = 8 s |

The previous uniform 2× playback left only about 12 seconds for all five capture concepts. Capture now receives 26 seconds, including eight seconds for opening annotation, drawing and reading the mark. Ordinary input/send controls do not receive separate narration. Simple outcomes get three seconds; new concepts get four to six seconds, and the multi-action annotation gets eight. This is a pacing judgment checked against actual playback, not a claim of universal reading speed.

Run `node --import tsx scripts/tutorial-replay/pacing-check.mjs` after exporting the standalone HTML. It records every caption's measured duration, captures each beat, verifies continuous playback and navigation cancellation, and checks mobile navigation. Evidence is written to `.aimo-build/tutorial-replay/pacing-audit/`.


## Homepage overview and release preparation

After the Web build:

```sh
node scripts/tutorial-replay/standalone.mjs --overview
node scripts/tutorial-replay/overview-check.mjs
# With the local homepage on port 38943:
node scripts/tutorial-replay/overview-check.mjs --homepage
node scripts/tutorial-replay/prepare-review.mjs
```

The overview export is `.aimo-build/tutorial-replay/preview/aimo-canvas-loop.html`. The visual check verifies four simultaneous stages on desktop and 1280×720 laptop screens, no automatic scene changes, loaded assets, mobile overflow, and returning from optional interaction details.

`prepare-review.mjs` creates a scoped source snapshot, tracked-file patch, dependency notes and SHA-256 manifest under `.aimo-build/tutorial-replay/release-review/`. This is **review-only, not a deployable release**. It runs the existing committed-source guard and independently checks that HEAD contains `/opt/aimo/current/SOURCE.json`'s commit. It does not stage, commit, merge, change production pointers or copy unrelated work into a release. Regenerate the lockfile on the integrated release baseline and use the normal release packager after the shared work is reviewed and committed.
