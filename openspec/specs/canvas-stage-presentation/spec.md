# canvas-stage-presentation Specification

## Purpose
Long task chains stay readable: finished work folds into stage strips when zoomed out, group boxes can be collapsed without hiding decisions, failures or results, and task cards switch between a working view of process and a present view of outcomes.

## Requirements

### Requirement: Finished runs collapse into stage strips at low zoom
At the `overview` and `preview` zoom levels the canvas SHALL replace each maximal sequence of two or more consecutive root-level runs (in `area.runRefs` order) that are `terminal`, `succeeded` and have no open task action with one transient stage node covering the members' bounding box. The stage node SHALL show the goal (first member's `taskPlan.goal`, else its intent truncated to 40 characters), the member count, and up to three verified deliverable names with an overflow count. Runs that are running, waiting for input, failed, cancelled, unknown, or have open decisions SHALL never be members and SHALL stay expanded. Clicking a stage node SHALL fit the view to its members at the `detail` level. A stage strip SHALL offer wrapping its tasks into a container. Stage nodes SHALL NOT be persisted as placements and SHALL NOT change any placement position.

#### Scenario: Pending decision breaks a stage
- **WHEN** runs R1..R5 are succeeded except R3 which waits for input
- **THEN** at overview zoom R1–R2 form one stage, R3 stays expanded, and R4–R5 form another stage

#### Scenario: Zoom into a stage
- **WHEN** the user clicks a stage node
- **THEN** the view fits its member cards and the zoom level becomes `detail`, showing the individual cards

### Requirement: Users can group cards into container nodes
The canvas SHALL let the user wrap the tasks of a stage strip into a group box (`resourceRef.kind = 'group'`, `label` as title) using the canvas's existing grouping, and SHALL let a group box be collapsed and expanded; members keep positions relative to the group so nothing moves on screen. Nodes SHALL be ordered parent-first for rendering. A collapsed container SHALL hide its children, retarget edges of hidden children to the container, and keep visible the count of open decisions, the count of failed or unknown members, and an outputs entry listing all member deliverables. Auto-layout SHALL treat a container as one rigid box and SHALL NOT move children inside it. Stage strips SHALL only consider root-level runs; runs inside a container follow the container's collapse state. Focusing a hidden card (search, outputs, link) SHALL expand its container or zoom to `detail` so the card becomes visible.

#### Scenario: Collapse and expand preserve positions
- **WHEN** a container is collapsed and expanded again
- **THEN** every child's absolute position equals its position before the collapse

#### Scenario: Collapsed container keeps exceptions visible
- **WHEN** a member run inside a collapsed container fails
- **THEN** the container shows a failure badge and the outputs entry still lists the member deliverables

### Requirement: Working and present views of a task card
The status bar SHALL offer a view mode `auto | working | present` persisted in local storage. In `working` mode (or `auto` while any run is non-terminal) a task card SHALL emphasize the current step list, worker package progress, blockers and open decisions. In `present` mode (or `auto` when all runs are terminal) a task card SHALL emphasize verified deliverables and the completion summary and SHALL keep steps, messages and executions available behind an expander. Neither mode SHALL hide open decisions, failures or unknown results, and neither SHALL create a second execution ledger.

#### Scenario: Present mode hides process, not problems
- **WHEN** view mode is `present` and a run failed
- **THEN** the card shows the failure and its message while step details stay collapsed

#### Scenario: Auto mode follows activity
- **WHEN** view mode is `auto` and the last run finishes successfully
- **THEN** cards switch from working emphasis to present emphasis without user action
