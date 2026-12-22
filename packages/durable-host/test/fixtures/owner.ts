import { createModels } from '@earendil-works/pi-ai/models';
import { acquireOwnerLock, durableSettings, startDurableHost } from '../../src/index.js';

const path = process.argv[2];
if (!path) throw new Error('Lock path required');
process.send?.({ kind: 'waiting' });
const storagePath = process.argv[3];
const host = storagePath ? await startDurableHost({
  storagePath, lockPath: path, models: createModels(), settings: durableSettings(), extensions: [],
}) : undefined;
if (!host) await acquireOwnerLock(path, { log: message => process.send?.({ kind: 'log', message }) });
process.send?.({ kind: 'acquired' });
process.on('message', async message => {
  if (message === 'exit') process.exit(0);
  if (message === 'close') {
    await host?.close();
    process.send?.({ kind: 'closed' });
  }
});
