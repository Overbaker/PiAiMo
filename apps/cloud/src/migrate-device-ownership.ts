// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseJson } from '@aimo/contracts';
import { Store } from './store.js';
import { ownershipPlan, applyOwnership, type StoredDevice, type OwnershipConfirmation } from './device-ownership.js';

// Default is read-only, including when the cloud owns the volume. Apply requires
// the cloud stopped, so Store can acquire its existing exclusive owner lock.
const args = process.argv.slice(2);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const directory = value('--data-dir'); const accountsFile = value('--accounts');
if (!directory || !accountsFile) throw new Error('Usage: node --import tsx scripts/migrate-device-ownership.ts --data-dir DIR --accounts FILE [--confirmations FILE] [--apply]');
const principalIds = parseJson<Array<{ principalId: string }>>(readFileSync(accountsFile, 'utf8')).map(a => a.principalId);
const confirmationsFile = value('--confirmations');
const confirmations = confirmationsFile ? parseJson<OwnershipConfirmation[]>(readFileSync(confirmationsFile, 'utf8')) : [];
if (!Array.isArray(confirmations)) throw new Error('Confirmations must be an array.');
if (args.includes('--apply')) {
  const store = new Store(resolve(directory));
  try {
    const plan = store.transaction(() => {
      const records = store.all<StoredDevice>('device'); const plan = ownershipPlan(records, principalIds, confirmations);
      const at = new Date().toISOString();
      for (const [index, record] of records.entries()) store.put('device', record.device.deviceId, applyOwnership(record, plan[index]!, at));
      return plan;
    });
    process.stdout.write(JSON.stringify({ applied: true, devices: plan }, null, 2) + '\n');
  } finally { store.close(); }
} else {
  const db = new DatabaseSync(join(resolve(directory), 'aimo.sqlite'), { readOnly: true });
  try {
    const records = db.prepare("SELECT data FROM records WHERE bucket='device' ORDER BY id").all().map(row => parseJson<StoredDevice>(row.data as string));
    process.stdout.write(JSON.stringify({ applied: false, devices: ownershipPlan(records, principalIds, confirmations) }, null, 2) + '\n');
  } finally { db.close(); }
}
