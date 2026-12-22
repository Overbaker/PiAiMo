// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { defineTool } from '@earendil-works/pi-durable';
import { Type } from '@aimo/host-api';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { fixture, context } from './support.js';

const [path, effectsPath, mode] = process.argv.slice(2);
const storage = await openNodeSqliteStorage(path!);
const tool = defineTool({ name: 'aimo_execute', replay: 'unsafe', parameters: Type.Object({}), async execute(_args, api) {
  const identity = `${api.taskId}:${api.callId}`;
  const effects: string[] = existsSync(effectsPath!) ? JSON.parse(readFileSync(effectsPath!, 'utf8')) : [];
  if (!effects.includes(identity)) { effects.push(identity); writeFileSync(effectsPath!, JSON.stringify(effects)); }
  if (mode === 'crash') process.exit(77);
  return { content: [{ type: 'text', text: 'effect applied' }] };
} });
const response = transcript => transcript.messages.some(message => message.role === 'toolResult') ? fauxAssistantMessage('done')
  : fauxAssistantMessage(fauxToolCall('aimo_execute', {}, { id: 'effect' }), { stopReason: 'toolUse' });
const f = await fixture({ storage, tools: [tool], response: Array.from({ length: 8 }, () => response) });
await f.delegate();
if (mode === 'abort') await f.conversation.abort(context, { background: true });
else { f.harness.resume(); await f.conversation.waitForIdle(context); }
await f.harness.close(context);
