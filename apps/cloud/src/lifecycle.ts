// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Process ownership ends on fatal Durable Session failure. Recovery belongs to the bounded service supervisor. */
export function cloudLifecycle(ports: { exit(code: number): void; report(error: unknown): void; timeoutMs?: number }) {
  let stopping = false;
  let failed = false;
  let closing = false;
  let owner: { stopAdmission(): void; close(): Promise<void> } | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const finish = () => { if (timeout) clearTimeout(timeout); ports.exit(failed ? 1 : 0); };
  const close = () => {
    if (!stopping || closing || !owner) return;
    closing = true;
    // Fence synchronously, before the first cleanup await. A failed Harness cannot admit any more work either.
    try { owner.stopAdmission(); }
    catch (error) { failed = true; ports.report(error); }
    void Promise.resolve().then(() => owner!.close()).then(finish, error => {
      failed = true; ports.report(error); finish();
    });
  };
  return {
    get stopping() { return stopping; },
    attach(value: NonNullable<typeof owner>) { owner = value; close(); },
    stop(fatal = false) {
      // Fatal cannot be downgraded by SIGTERM or a successful cleanup racing with it.
      failed ||= fatal;
      if (!stopping) {
        stopping = true;
        // Includes startup-before-attach and a failed/hung Harness.close(). Always fail on timeout.
        timeout = setTimeout(() => ports.exit(1), ports.timeoutMs ?? 45_000);
      }
      close();
    },
  };
}
