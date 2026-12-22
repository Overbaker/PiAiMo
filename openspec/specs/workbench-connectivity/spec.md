# workbench-connectivity Specification

## Purpose
Give users accurate and timely connection information across conversation synchronization, execution devices and Rhino/Grasshopper targets, while preserving drafts and execution evidence during disconnects and recovery.

## Requirements

### Requirement: Connection indicators identify their layer and freshness
The workbench SHALL distinguish conversation synchronization, device connection, Router/host readiness and target availability. It SHALL display the last successful observation and mark expired or failed refreshes as stale or unknown. A connected conversation SHALL NOT imply a connected device; a connected device SHALL NOT imply a usable document or component. Stale data SHALL NOT retain a current-ready presentation.

#### Scenario: Cloud reachable but Connector offline
- **WHEN** conversation synchronization succeeds and the selected Connector disconnects
- **THEN** conversation synchronization remains connected while device and dependent target status indicate the actual unavailable or stale state

#### Scenario: Device online but GH not ready
- **WHEN** the Connector is online and GH is unloaded or discovery is partial
- **THEN** the view shows the separate host limitation and does not claim the GH document is executable

### Requirement: Stream lifecycle cannot leave a false online indicator
The workbench SHALL leave connected state on unexpected stream completion, error or loss of synchronization, enter reconnecting before another attempt, and restore connected only on a successful current subscription. Intentional cancellation SHALL NOT update another conversation's indicator. Recovery SHALL preserve cursor reconciliation without submitting model work or replaying host operations.

#### Scenario: Clean stream EOF
- **WHEN** an established event stream ends without an exception
- **THEN** the indicator immediately leaves online state and reflects reconnecting or disconnected until the current stream establishes again

#### Scenario: Switch conversation during recovery
- **WHEN** a previous conversation's subscription or snapshot resolves after navigation
- **THEN** it cannot replace the current conversation's status, messages or selected targets

### Requirement: Device refresh is bounded and rejects obsolete responses
Device and target status SHALL refresh automatically with bounded traffic, on return to the application, and on explicit refresh. Responses SHALL apply only to their originating principal, project, device and request generation. Partial failure SHALL preserve labelled last-known facts without presenting them as current observations. Refresh SHALL NOT modify working-set permissions or execute host writes.

#### Scenario: Switch devices while discovery is pending
- **WHEN** discovery for A returns after the user has selected B
- **THEN** A's response cannot overwrite B's targets or capabilities

#### Scenario: Refresh fails after a successful observation
- **WHEN** a subsequent refresh times out
- **THEN** the UI shows stale or unavailable status with the prior observation time and offers retry while retaining local drafts and selected resource identities
