import type { TargetAddress } from '@aimo/contracts/executor';
import { win32 } from 'node:path';
import type { ProcessTableObservation } from './process-table.js';
import { field } from './generated/router-client.js';

export interface HostProcessObservation { hostInstanceId: string; processId: number; processStartUtc: string; imagePath?: string }
const metadata = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;

function identity(value: unknown): HostProcessObservation | undefined {
  const hostInstanceId = field(value, 'hostInstanceId'), processId = field(value, 'processId'), time = field(value, 'processStartUtc');
  if (field(value, 'state') !== 'Ready' || !['Rhino', 'Grasshopper'].includes(String(field(value, 'kind')))
    || typeof hostInstanceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(hostInstanceId) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(hostInstanceId)
    || typeof processId !== 'number' || !Number.isSafeInteger(processId) || processId <= 0
    || typeof time !== 'string' || !Number.isFinite(Date.parse(time)) || Date.parse(time) <= 0) return undefined;
  const path = field(value, 'processImagePath') ?? field(value, 'imagePath') ?? field(value, 'executablePath');
  return { hostInstanceId, processId, processStartUtc: new Date(time).toISOString(), ...(typeof path === 'string' && path ? { imagePath: path } : {}) };
}
const sameProcess = (a: HostProcessObservation, b: HostProcessObservation) => a.processId === b.processId && a.processStartUtc === b.processStartUtc;

/** Freeze only an observed process bound to the request's exact host instance. Never retrofit old journals. */
export function observeHostProcess(target: TargetAddress, instances: unknown[]): HostProcessObservation | undefined {
  const selected = metadata(target); if (!selected) return undefined;
  const matches = instances.filter(value => field(value, 'hostInstanceId') === selected.hostInstanceId).map(identity).filter((value): value is HostProcessObservation => value !== undefined);
  const first = matches[0];
  return first && matches.every(value => value && sameProcess(first, value)) ? first : undefined;
}

/** Process-table evidence only: a missing pipe/listener is not a missing OS process. */
export function compareHostProcess(target: TargetAddress, original: HostProcessObservation | undefined, observed: ProcessTableObservation): 'same' | 'replaced' | 'unknown' {
  const selected = metadata(target);
  if (!selected || !original || original.hostInstanceId !== selected.hostInstanceId) return 'unknown';
  const validated = identity({ ...original, Kind: 'Rhino', State: 'Ready' });
  if (!validated || !observed || observed.processId !== validated.processId) return 'unknown';
  if (observed.state === 'exited') return 'replaced';
  if (observed.state !== 'alive' || typeof observed.processStartUtc !== 'string'
    || !Number.isFinite(Date.parse(observed.processStartUtc)) || Date.parse(observed.processStartUtc) <= 0) return 'unknown';
  if (new Date(observed.processStartUtc).toISOString() !== validated.processStartUtc) return 'replaced';
  // Image paths corroborate identity when available; path differences alone do not prove exit.
  if (validated.imagePath && observed.imagePath && win32.normalize(validated.imagePath).toLowerCase() !== win32.normalize(observed.imagePath).toLowerCase()) return 'unknown';
  return 'same';
}

export function hostProcessReplaced(target: TargetAddress, original: HostProcessObservation | undefined, observed: ProcessTableObservation): boolean {
  return compareHostProcess(target, original, observed) === 'replaced';
}
