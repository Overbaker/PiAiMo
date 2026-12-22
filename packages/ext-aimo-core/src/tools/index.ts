import { checkpointTool } from './checkpoint.js';
import { localAgentTools } from './local-agent.js';
import type { HostApi } from '@aimo/host-api';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import { executeTool } from './execute.js';
import { executionTool } from './execution.js';
import { reloadHostTool } from './reload.js';
import { scopeTool } from './scope.js';
import { askTool } from './ask.js';
import { completeTool } from './complete.js';
import { canvasPort, canvasTools } from './canvas.js';

export function coreTools(host: HostApi): ToolRegistration[] {
  const canvas = canvasPort(host);
  return [executeTool(host), executionTool(host), reloadHostTool(host), scopeTool(host), askTool(host), completeTool(host, canvas), checkpointTool(host), ...localAgentTools(host), ...(canvas ? canvasTools(canvas) : [])];
}
