# workbench-inspector-sidebar Specification

## Purpose

Provide a selection-driven sidebar for reusable design parameters and sourced model metrics, keeping the canvas available while users inspect, edit, save and run design versions.

## Requirements

### Requirement: Parameters use a nonmodal selection sidebar
The workbench SHALL show selected parameter programs in a collapsible sidebar with parameter count, typed controls, units, validation, code, version history, save and explicit run actions. Parameter creation from code SHALL use the same sidebar surface.

#### Scenario: Edit while using the canvas
- **WHEN** a user selects a parameter card or activates its edit action
- **THEN** its controls appear in the sidebar without a modal backdrop and the canvas and conversation remain operable
- **AND** editing alone does not execute code; saving and running retain the existing immutable-version and submission-recovery semantics

#### Scenario: Create a program from code
- **WHEN** a user chooses to save a code artifact as a parameter node
- **THEN** the sidebar provides parameter definitions and template editing and opens the created node after successful persistence

### Requirement: Selection changes preserve parameter drafts
The workbench SHALL preserve unsaved parameter drafts during node switching or sidebar collapse within the current project, distinguish exact artifact versions, and prevent asynchronous responses for an old selection from replacing current sidebar content.

#### Scenario: Switch and return
- **WHEN** a user edits program A, inspects B, and reopens A without changing project
- **THEN** A retains its draft values and dirty status, while B only shows B's values

#### Scenario: Save and redraw
- **WHEN** a parameter version is saved or the same selected card is redrawn
- **THEN** the active editor retains its input state and displays the correct saved version without duplicate editors

#### Scenario: Clear or change project
- **WHEN** selection is cleared, multiple cards are selected, or the project changes
- **THEN** no editable form is presented as belonging to the wrong selection, and project changes clear cached sidebar contents and model resources

### Requirement: Model quantities and metrics appear beside the model
The workbench SHALL render GLB in the central work area with geometry quantities and sourced domain metrics in the sidebar. It SHALL display metric count, values, units, exact model version and sources, and explicitly identify absent or invalid metrics.

#### Scenario: Inspect GLB quantities
- **WHEN** a supported GLB is selected or opened
- **THEN** its geometry renders in the central area and mesh count, triangle count and bounding dimensions appear in the sidebar alongside supplied domain metrics
- **AND** orbit, zoom, reset, download and source navigation remain available

#### Scenario: Missing metrics and delayed loading
- **WHEN** metrics are absent, invalid or an old model finishes loading after selection changes
- **THEN** the selected model's sidebar displays an appropriate empty/error state and never adopts another model's metrics

### Requirement: Sidebar remains usable across layouts
The workbench SHALL provide keyboard-accessible collapse/reopen controls, scrollable sidebar contents and accessible actions on desktop and narrow screens, coordinated with the conversation and library panels.

#### Scenario: Long forms on a narrow screen
- **WHEN** a program has many controls or the viewport is narrow
- **THEN** all controls and save/run actions remain reachable by scrolling, without horizontal page overflow or a modal focus trap
