---
name: recipe-gh-cluster-refactor
description: recipe gh cluster refactor
digest: "Inspect the exact GH document, graph and component metadata. Export and verify a managed .gh snapshot before any edit. Inventory boundary wires and data trees; preserve identities, ports, paths and ordering. No cluster creation operation is assumed. Native API use requires a separately observed compatible code lane and verified signatures. If unavailable stop with the missing capability; verify graph/data/preview and save a separate result."
requires: [{"name": "gh_export_snapshot", "version": "1.0.0", "scope": "GhDocument"}, {"name": "gh_get_document_info", "version": "1.0.0", "scope": "GhDocument"}, {"name": "gh_save_document", "version": "1.1.0", "scope": "GhDocument"}, {"name": "gh_get_graph", "version": "1.0.0", "scope": "GhDocument"}, {"name": "gh_get_component_info", "version": "1.0.0", "scope": "GhDocument"}]
---

# Refactor a Grasshopper cluster safely

This recipe never asserts that an operation or a code lane is available. Missing requirements make it not applicable. Discover the exact document and operation versions, not a Rhino catalog.

1. Inspect with gh_get_document_info@1.0.0, gh_get_graph@1.0.0 and gh_get_component_info@1.0.0. Record selected object identities, boundary inputs/outputs, wire endpoints, data-tree paths and ordering, solver errors and the expected output/preview. Do not treat a group as a native cluster.
2. Before any edit, export gh_export_snapshot@1.0.0 using Path="aimo-managed-output" and managedOutput.name="Original_Backup.gh". Verify the receipt and its localOutputPath (the backup stays on the device and is never uploaded); reconcile an incomplete execution before proceeding. Export does not save or rebind the source.
3. Native Grasshopper clusters are GH_Cluster objects, not AiMo controller scaffolds. No cluster-create, cluster-explode or cluster-replace operation is registered by this recipe. The cluster's internal document and its boundary parameters need native API handling; never assume that moving canvas objects or wrapping a script preserves that boundary. Before any native API edit, independently verify the installed SDK signatures and obtain an observed compatible execution lane and edit authorization. If those prerequisites cannot be established, report the missing capability and stop with the preserved original. Never guess a GH_Cluster method signature or an operation name.
4. When an authorized implementation is available, preserve boundary wire mapping, port order and data-tree behavior. Apply a bounded change, compare graph/component evidence and actual outputs to the baseline, inspect a current preview, and reconcile uncertain effects instead of repeating writes.
5. Save the verified result separately through gh_save_document@1.1.0 with Path="aimo-managed-output" and managedOutput.name="Cluster_Refactored.gh". Verify the save receipt and deliver the saved definition as a gh_document; retain the backup and original file.

## Native API reference

`GH_Cluster` lives in `Grasshopper.Kernel.Special`. McNeel's historical example constructs one, uses `CreateFromDocument` or `CreateFromFilePath`, adds it to a `GH_Document`, and copies output `VolatileData` before cleanup. These are native API concepts, not AiMo operation names, and the example explicitly warns about SDK changes: verify signatures against the installed host before using them. Never load an arbitrary device path. [McNeel author example](https://www.grasshopper3d.com/forum/topics/custom-vb-c-python-etc-component-that-loads-a-cluster-and-or-gh).

The documented `GH_Document.CreateAutomaticClusterHooks` derives hooks from unconnected inputs and terminal outputs; that automatic selection must be checked against the intended refactor boundary, not accepted as proof of semantic equivalence. [GH_Document methods](https://developer.rhino3d.com/api/grasshopper/html/Methods_T_Grasshopper_Kernel_GH_Document.htm).
