# Release consistency Specification

## Purpose

Ensure distributable AiMo Node releases come from one identified committed source tree and retain explicitly required deployed changes, rather than accidentally packaging stale or conflicting build outputs.

## Requirements

### Requirement: Release artifacts originate from committed source
Packaging SHALL build the distributable outputs and skill bundle from a clean export of the identified Git commit using its lockfile. Dirty source and a source identity change during packaging SHALL be rejected. Existing working-tree dist output SHALL NOT be copied as build evidence.

#### Scenario: Stale build outputs in the working tree
- **WHEN** local dist contains files from an older implementation
- **THEN** the package is built from the committed export and cannot include those stale files

#### Scenario: Uncommitted or concurrent source change
- **WHEN** source is dirty before packaging or its committed identity changes while packaging
- **THEN** packaging fails without claiming the artifact matches the source commit

### Requirement: Required release ancestry is enforced
Packaging SHALL reject a candidate that does not contain every explicitly required ancestor. It SHALL support deriving the required source commit from a previous release's provenance file and SHALL reject malformed or missing provenance when that option is used.

#### Scenario: Independent feature branch would remove a deployed change
- **WHEN** a candidate lacks an explicitly required deployed feature commit
- **THEN** packaging fails before dependency installation or deployment

### Requirement: Packaged provenance is verifiable
The package SHALL include the source commit, source tree, and resolved required ancestor identities in a provenance file covered by its per-file hash manifest. This evidence SHALL NOT imply successful behavioral acceptance by itself.

#### Scenario: Inspect a staged release
- **WHEN** an operator validates a staged package
- **THEN** its source identity and required ancestors can be checked alongside all packaged file hashes

### Requirement: Installed Connector verification follows effective module resolution
Deployment verification SHALL resolve the protocol module using the installed Node executable and application directory, verify its files against the candidate, and validate a representative execution request. An unused newer workspace copy SHALL NOT prove that the active dependency is updated.

#### Scenario: Physical dependency copy remains old
- **WHEN** packages/contracts is updated but node_modules resolves a separate older copy
- **THEN** deployment verification fails before claiming readiness

#### Scenario: Effective dependency matches candidate
- **WHEN** the actual module accepts the representative request and every protocol file matches the candidate
- **THEN** verification reports the effective module path and checked file count without dispatching host work

### Requirement: Cloud release carries a verifiable compile sidecar with host-identical reference versions
When the cloud release includes a candidate compile sidecar, the release SHALL package the sidecar binaries and the exact reference assembly versions it compiles against, SHALL record those versions in the release provenance next to the source commit, and SHALL verify at service start that the packaged versions match the recorded ones. The sidecar SHALL NOT restore packages from the network at build or run time. A release whose recorded reference versions differ from the versions pinned in the committed source SHALL be rejected by the packaging step.

#### Scenario: Provenance lists reference versions
- **WHEN** a release is packaged with the compile sidecar
- **THEN** its provenance names the sidecar build and each reference assembly with its pinned version

#### Scenario: Pinned version drifts
- **WHEN** the committed source pins a reference version different from the one the packaging step can supply offline
- **THEN** packaging fails with both versions named and no release archive is produced

#### Scenario: Service start verifies the sidecar
- **WHEN** the service starts and the packaged sidecar or reference set does not match the release provenance
- **THEN** candidate compile checks report `not_run` with that reason while the rest of the service starts normally
