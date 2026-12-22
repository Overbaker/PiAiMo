# web-workbench-interaction Specification

## Purpose

为 AiMo 电脑端设计工作台提供一致、可读且可访问的对话与资料画布交互，让用户在多份参考、长对话和持续任务之间定位内容、表达修改意图并检查成果，同时保持版本引用、保存状态与实际任务执行语义。

## Requirements

### Requirement: Desktop text and actions remain legible

Interface density SHALL be automatic, following first-principles spatial design where the primary canvas remains clean and unoccluded: panels SHALL adapt to the available CSS viewport width and height, independently of device pixel ratio, and canvas card detail SHALL follow the canvas zoom level; a manual density preference SHALL NOT be offered. Dialogue dock text and composer input SHALL be at least 13 CSS pixels at the default browser root font size. Meaningful secondary labels SHALL remain at least 12 CSS pixels with at least 4.5:1 text contrast. Common icon actions SHALL have accessible names, visible focus, and targets of at least 32×32 CSS pixels. Desktop viewports SHALL keep the primary canvas, dialogue composer, save state and essential primary actions reachable without overlapping controls. Infrequent configurations, secondary item manipulations, and heavy properties SHALL NOT clutter the front surfaces of node cards or primary headers, but SHALL be delegated to right-click context menus and dedicated inspection drawers.

#### Scenario: Laptop and large desktop remain usable
- **WHEN** the workspace is viewed at 1366×768, 1440×900, 1920×1080, 2560×1440 or 3840×2160 CSS pixels
- **THEN** the composer and primary controls remain within the viewport and normal interface text stays at or above the readable minimum
- **AND** narrower viewports use the narrower panel layout automatically, without a density setting

#### Scenario: Choose reading density on a scaled display
- **WHEN** the user wants a denser or roomier view on a laptop or a large monitor, or changes device pixel ratio without changing the CSS viewport
- **THEN** no manual density setting is offered: panel layout follows the CSS viewport and card detail follows canvas zoom, and a device pixel ratio change alone does not change layout dimensions or font sizes

#### Scenario: Surface clutter minimization
- **WHEN** a user views node cards and top headers on the workspace
- **THEN** only primary identifying information, high-fidelity preview, and primary connection affordances are displayed on the front surface
- **AND** secondary actions such as rotation, renaming, duplication, trashing, and preference toggling are accessible via context menu rather than static button clusters

### Requirement: Conversation layout changes preserve working state

The workbench SHALL provide an always-visible dialogue dock on the primary canvas in exactly two forms, floating at the bottom or docked on the right, and SHALL remember the chosen form across reloads. Switching forms SHALL retain the same draft, reference selection, conversation, pending clarification and event connection. Run information and clarifications SHALL be reachable from task cards and the task drawer while the dock remains immediately reachable and keyboard-accessible.

#### Scenario: Change layout with an unsent draft
- **WHEN** the user switches a dock containing a draft between the floating and right-docked forms and reloads
- **THEN** the draft and references remain intact, the chosen form is restored, and no task, cancellation or duplicate event subscription is issued

#### Scenario: Dialogue dock is immediately accessible on canvas
- **WHEN** the user works within the canvas view
- **THEN** the dialogue composer is prominent and usable for prompting the agent
- **AND** the user does not need to search through collapsed panels or nested forms to enter natural language instructions

### Requirement: Conversation content is structured and safe

The workbench SHALL render paragraphs, headings, lists, emphasis, quotes, code and tables from assistant messages, and allow copying the original message text. It SHALL show raw HTML as inert text, reject executable link schemes and avoid loading untrusted remote images. Long user messages SHALL be expandable without losing their full text, and tool messages SHALL be distinguishable and collapsible.

#### Scenario: Read a formatted design response
- **WHEN** an assistant returns a design response containing lists, emphasis, code and a table
- **THEN** the response uses semantic elements, keeps wide content within its scrollable container, and offers an original-text copy action

#### Scenario: Untrusted message content cannot execute
- **WHEN** message text contains HTML handlers, script elements or executable links
- **THEN** it remains inert and no script, remote image request or executable navigation is produced

### Requirement: Streaming updates respect the reading position

New or updated messages SHALL follow the conversation bottom only when the user is already reading the latest content. While the user reads older content, updates SHALL preserve the visible message position and expose an explicit action to return to the latest message. Unchanged messages and expanded details SHALL not be needlessly recreated.

#### Scenario: Read history during an update
- **WHEN** a user scrolls into history and another message or artifact update arrives
- **THEN** the current reading position remains stable and the user can choose to return to the latest content

### Requirement: Composer references show the exact submission context

The composer SHALL display the selected reference name, immutable version, page and associated annotation count, with a preview when available. Users SHALL be able to remove a reference from the next message and locate it on the canvas. Suggestions SHALL only populate the draft until explicitly sent. Upload and active-run submission guards SHALL remain effective.

#### Scenario: An empty draft is not a submission
- **WHEN** the draft contains neither non-whitespace intent nor selected references
- **THEN** the send action remains disabled, and an upload never submits a task automatically

#### Scenario: Send references without typing a prompt
- **WHEN** the user selects available references with an empty text draft
- **THEN** the composer offers an explicit send-references action, describes that it will first analyze the references, and submits a readable default analysis intent with the exact selected versions/pages/annotations only after that action

#### Scenario: Select two reference pages
- **WHEN** two cards or PDF pages are selected for a message
- **THEN** the composer identifies both exact pages and their annotations, and the accepted run retains those frozen identities after later canvas changes

#### Scenario: Use a starting suggestion
- **WHEN** the user selects a suggestion in an empty conversation
- **THEN** it populates and focuses the draft without submitting a run

### Requirement: Composer submission retains its originating context

A send action SHALL retain its originating conversation, account, board and intended reference snapshot through asynchronous saving and submission. Before dispatch, a changed conversation/account/board, changed selected input or another active run SHALL stop the new submission with an explanation. A delayed receipt SHALL not clear a newer draft or change another conversation. An uncertain retry SHALL retain its original request identity and frozen payload.

#### Scenario: Switch projects while saving before send
- **WHEN** a user sends a message and switches projects before the prerequisite board save finishes
- **THEN** no run is dispatched to the new project and its draft remains intact

#### Scenario: Change references while saving before send
- **WHEN** selected input or annotations change before dispatch
- **THEN** the unsent operation stops for review instead of silently sending the changed input

#### Scenario: A receipt arrives after navigation or further typing
- **WHEN** a previously dispatched request returns after the user switches conversation or writes a new draft
- **THEN** the receipt remains associated with its original request and does not erase the newer working state

### Requirement: Composer cancellation targets the active run

The composer SHALL expose cancellation while the current conversation has an active run, including while historical results are inspected. It SHALL display cancellation requested separately from a confirmed cancelled terminal result and prevent duplicate in-flight cancellation requests.

#### Scenario: Cancel while inspecting a historical result
- **WHEN** the user views an older completed run and selects cancellation in the composer
- **THEN** the request targets the active run and leaves the historical result unchanged

### Requirement: Artifact navigation is visual and precise

Generated artifact entries SHALL show a readable name, version, preview or truthful fallback, and an explicit canvas destination. Selecting an existing artifact SHALL focus its card in the visible canvas area; missing metadata SHALL be resolved using the exact artifact reference. Search and reference/generated filtering SHALL affect the library display without losing comparison selections or modifying artifacts.

#### Scenario: Follow a generated result with delayed metadata
- **WHEN** the user selects a result whose metadata arrives after task completion
- **THEN** the workbench resolves that version and locates or adds its card without duplicating an existing card

#### Scenario: Filter the library after selecting a comparison
- **WHEN** the user searches or changes the reference/generated filter
- **THEN** matching entries are displayed, empty results are explained, and existing comparison choices are retained

### Requirement: Canvas navigation fits the visible content

The canvas SHALL offer fit-all, focus-selection, exact 100% zoom, incremental zoom and a minimap. Fit and focus SHALL account for rotated card bounds and visible floating panels. Navigation SHALL not modify saved positions, annotation coordinates, selected versions or pending board edits. Empty content SHALL yield a valid viewport.

#### Scenario: Fit content while panels are visible
- **WHEN** the user fits multiple cards with the conversation and library visible
- **THEN** the target content is placed within the unobscured canvas area without changing the board revision or card data

#### Scenario: Navigate through the minimap
- **WHEN** the user chooses a location in the minimap
- **THEN** the visible viewport moves to that location and the map indicates the current view and selected cards

### Requirement: Canvas selection supports grouped manipulation

Selection mode SHALL support drag selection on empty canvas, additive selection and dragging all selected cards together. A contextual selection toolbar SHALL expose reference-to-conversation, focus, available preview and remove actions. Cancelling a gesture SHALL restore the pre-gesture state without queuing an edit.

#### Scenario: Move a selection as a group
- **WHEN** the user selects two cards and drags one
- **THEN** both move by the same world-coordinate delta and preserve their artifact, page and annotation identities

#### Scenario: Cancel a drag
- **WHEN** a drag is interrupted by Escape, pointer cancellation or a board switch
- **THEN** temporary visuals are removed and no part of the drag is saved

### Requirement: Undo and redo operate on user actions

One multi-card drag or remove action SHALL be one undo/redo step. Undo and redo SHALL remain available after a successful save and preserve unrelated concurrent changes after explicit conflict merge. A new edit after undo SHALL clear the redo branch. Persistence SHALL continue to use existing optimistic revisions and operation limits.

#### Scenario: Undo a saved group move
- **WHEN** a group move is saved and then undone
- **THEN** all members return together, the reversal is marked unsaved until acknowledged, and redo restores the group move

#### Scenario: Merge unrelated changes before undo
- **WHEN** a local action is rebased onto another editor's unrelated board change
- **THEN** undo reverses only the local action and preserves the other editor's change

### Requirement: Keyboard interaction respects focus

The workbench SHALL expose discoverable shortcuts for tools, fit, selection, zoom, undo and redo. Text fields, editable content and open modal dialogs SHALL retain native editing semantics; canvas shortcuts SHALL not remove or move cards from those contexts. Temporary pan SHALL end when its key is released or the window loses focus.

#### Scenario: Submit with Enter while using an input method
- **WHEN** Enter is pressed in the composer
- **THEN** a ready message is submitted, Shift+Enter inserts a newline, Ctrl/Cmd+Enter remains supported, and composing input or a confirmation key within 120ms of composition ending does not submit

#### Scenario: Edit a message with canvas content selected
- **WHEN** the user types tool letters, selects all, deletes text or invokes native undo inside the composer
- **THEN** only text editing occurs and canvas data and selection remain unchanged

#### Scenario: Use temporary pan
- **WHEN** the user holds Space on the canvas, pans, and releases it or leaves the window
- **THEN** the previously chosen canvas tool is restored

### Requirement: Conversation deliverables exclude process material
Main conversation result entries and task-step artifact entries SHALL show only explicitly classified deliverables. Process evidence and intermediate files SHALL remain available behind a collapsed process-files control and a library process filter. Unknown metadata SHALL NOT be labeled as a delivered result. Classification updates SHALL survive refresh and preserve existing canvas cards and comparison selections.

#### Scenario: Many reports and one delivered image
- **WHEN** a task generates reports, execution code and screenshots and then delivers one image
- **THEN** the conversation shows the delivered image as its result and places remaining files in process details
- **AND** the library distinguishes references, deliverables and process material

#### Scenario: Metadata arrives after completion
- **WHEN** completion or a delayed artifact metadata update changes the visible delivery selection
- **THEN** the result and task-step entries refresh using the exact version without dropping process files or modifying the canvas

### Requirement: Responsive conversation geometry retains user intent

The workbench SHALL bound floating and docked conversation panels by the available workspace, including low-height windows and resized browser windows. A constrained viewport SHALL reduce spacing and composer height before allowing controls to become unreachable. Dense conversation layout SHALL reserve more space for message history than comfortable layout at the same desktop viewport, with no horizontal document overflow. User-selected conversation width SHALL be retained separately from the width currently allowed by the viewport. Returning to a larger viewport SHALL restore that preference. Resizing or changing density SHALL retain draft/input DOM identity, references, conversation and event connection, and a stable reading anchor while reading history.

#### Scenario: Shrink and restore a wide conversation
- **WHEN** a user widens a conversation, shrinks the browser and later enlarges it
- **THEN** the panel first fits the smaller workspace and then restores the selected width without another drag

#### Scenario: Compact long conversation on a laptop
- **WHEN** the same long conversation is displayed at 1440×900 in comfortable then compact density
- **THEN** compact density increases visible message area and decreases paragraph height while preserving readable text, at least 32px action targets and the unsent draft

#### Scenario: Low-height and narrow browser windows
- **WHEN** the viewport becomes 1280×600 or 800×600 CSS pixels
- **THEN** the conversation and composer remain reachable inside the workspace without document horizontal overflow

### Requirement: Device and routing controls have a dedicated tab
The workbench SHALL provide a dedicated device-and-routing tab outside the conversation message and composer layout. Machine state, device selection, routing policy and execution-method controls SHALL be located there. Conversation mode SHALL retain at most a compact associated-resource summary and navigation or blocking-action entry. Tab navigation SHALL preserve draft, references, scroll position, pending input, active task and event subscription. Controls SHALL remain keyboard accessible in floating, sidebar and narrow layouts.

#### Scenario: Read a long conversation
- **WHEN** the conversation tab is active
- **THEN** device and routing forms consume no vertical space in the message/composer area, and the user can open their dedicated tab without losing reading position

#### Scenario: Clarification arrives on another tab
- **WHEN** a task needs a working-set decision while the device-and-routing tab is open
- **THEN** a visible pending-action indicator leads to the same clarification without restarting the run or losing the tab draft

### Requirement: Related documents are identifiable and explainable
The workbench SHALL group resources by device, Rhino host and evidenced document relationship, showing role, permitted use, association origin and availability. Unsaved or same-name documents SHALL have distinct session labels and identifying metadata, with a preview when available. Host diagnostics SHALL not appear as interchangeable working-file choices. Users SHALL be able to edit the working set and see the effect on future work before confirming an expanded scope.

#### Scenario: Three unnamed GH documents
- **WHEN** three GH documents have the same display name
- **THEN** each has a distinct visible label and host context, additional identifying information is available, and choosing one fixes that exact document identity

#### Scenario: Working set proposal
- **WHEN** AI proposes adding a Rhino output document
- **THEN** the user sees the old and proposed associations, affected role and reason, and can accept or adjust them without granting unrelated device access

### Requirement: Right-click context menus govern secondary configurations

The workspace SHALL provide context-aware right-click menus on empty canvas space, node cards, and edge connections:
1. Canvas background: Actions to create task area, create workflow, open library, trigger upload, auto-arrange nodes, fit view, and view preferences.
2. Node cards: Actions to view details, inspect in host, set as prompt reference, rename, duplicate, copy link, cycle pages, rotate view, toggle document permissions (read/edit/output), and remove/trash.
3. Edge connections: Actions to switch relation type and disconnect edge.

Context menus SHALL close on outside click or Escape key, respect viewport boundaries, support keyboard navigation, and execute without losing the active selection or uncommitted drafts.

#### Scenario: Right-click card opens contextual menu
- **WHEN** the user right-clicks on a resource or artifact card
- **THEN** an elegant context menu appears at pointer coordinates showing object-specific actions
- **AND** activating an action executes the mutation while closing the menu

#### Scenario: Right-click canvas background
- **WHEN** the user right-clicks an empty area on the canvas
- **THEN** a canvas context menu appears offering node creation, alignment, and view actions

### Requirement: Minimalist high-elegance node presentation

Node cards rendered on the canvas SHALL feature a minimalist, high-elegance design system:
- Clean header with clear semantic type badge, legible title, and subtle status pill.
- High-fidelity visual preview with proper aspect ratio containment and clean contrast.
- Visual handles for connections positioned cleanly without visual artifacts.
- No static footer button soup on the card face: at most two primary direct-action buttons, excluding task decision actions and key parameter controls, which belong on the card by design.

#### Scenario: Inspect card appearance
- **WHEN** a user observes multiple nodes on the canvas
- **THEN** cards maintain uniform, aesthetic elevation, subtle border styling, and clear visual hierarchy
- **AND** no more than two primary direct-action buttons are shown on the card face, not counting task decision actions (the options of a decision waiting on that card) or a parameter program card's key parameter controls

### Requirement: The home page lists experience libraries beside projects
For a signed-in user the home page SHALL show a "Libraries" section beside the project library, built from the same card and list components, that lists the shared experience library and one library per project with its entry count and last update. Opening a library SHALL show its entries with search, each entry's summary, evidence level (verified or unverified) and lifecycle state, and SHALL open an entry detail with summary, detail text, facts, source runs and artifacts, revision history and the runs that recalled it. The user SHALL be able to enable or disable a project library or the shared library and to archive or restore an entry from this section; no other management interface SHALL exist. The section SHALL use only Material 3 tokens and SHALL NOT appear while signed out.

#### Scenario: Browse a project library from the home page
- **WHEN** a signed-in user opens the Libraries section and selects a project library
- **THEN** its published entries are listed with search, and selecting one shows its sources, versions and the runs that recalled it

#### Scenario: Disable a library
- **WHEN** the user switches a project library off in the Libraries section
- **THEN** the library shows as disabled and later runs of that project neither recall from it nor add to it

### Requirement: Task cards show recalled experience and offer the only manual capture
A task card whose run recalled experience SHALL show how many entries it referenced, naming them on hover, and a card whose run recalled nothing SHALL show no such line. A finished task card's context menu SHALL offer "写入经验…" (write experience), which asks for one optional note and creates one entry from that run without a model call; this menu action SHALL be the only manual way to create an entry.

#### Scenario: Card of a run that recalled entries
- **WHEN** a run recalled one entry from its project library
- **THEN** its task card shows "参考了 1 条经验" and the entry's title is available on hover

#### Scenario: Write experience from a card
- **WHEN** the user chooses "写入经验…" on a finished task card and confirms a note
- **THEN** the project library gains one entry sourced from that run, and choosing it again for the same run does not create a second entry
