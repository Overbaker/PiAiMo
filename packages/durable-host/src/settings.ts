import type { HarnessSettings } from '@earendil-works/pi-durable';

export function durableSettings() {
  return {
    compaction: { enabled: true, reserveTokens: 65536, keepRecentTokens: 32768, backgroundTokens: 131072 },
    toolExecution: 'parallel',
    progress: { persistWithinMs: 0, partialIntervalMs: 100, outputIntervalMs: 250 },
    steeringMode: 'all',
    followUpMode: 'one-at-a-time',
  } as const satisfies HarnessSettings;
}
