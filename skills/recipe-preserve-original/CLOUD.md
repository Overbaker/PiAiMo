# Preserve the original Grasshopper definition

This recipe is conditional on the selected target's observed catalog. Missing requirements make it not applicable; do not substitute arbitrary code or invent an operation.

1. Discover the exact authorized GH document, then inspect it with gh_get_document_info@1.0.0. Record its identity, source path and modified state. Preserve working-set permissions.
2. Before any edit, run gh_export_snapshot@1.0.0 with Path="aimo-managed-output" and managedOutput.name="Original_Backup.gh". Verify the successful execution and the receipt's localOutputPath; the backup stays on the device and is never uploaded. A snapshot serializes the current definition without changing its source path, modified state or content. If delivery is incomplete, reconcile that execution; do not begin edits.
3. Perform only the separately discovered and authorized edits requested by the user. The recipe grants no write capability. Keep the backup immutable.
4. Inspect the result and required previews. Save a separate managed result using gh_save_document@1.1.0 with Path="aimo-managed-output" and managedOutput.name="Refactored_Result.gh". This save-as changes the active definition's path; it must not overwrite the original. Verify the succeeded save receipt and the definition's new saved path before claiming preservation, then deliver it as a gh_document.
