// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from './projection.js';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { LiveDoc, type Harness, type TaskRecord, type SubmissionRecord, type Cursor, type Storage, type CommitPublication } from '@earendil-works/pi-durable';

export interface TaskBindingPorts {
  requestRun(conversationId: string, requestId: string): string | undefined;
  read(taskId: string): string | undefined;
  save(taskId: string, runId: string): void;
}
export interface BindingSizes { submissions: number; tasks: number; children: number; runs: number }
export interface TaskBindingSubscription { (): void; sizes(): BindingSizes }

export class RuntimeTaskBindings {
  private readonly submissions = new Map<number, SubmissionRecord>();
  private readonly tasks = new Map<number, TaskRecord<unknown, unknown, unknown>>();
  private readonly children = new Map<number, Set<number>>();
  private readonly runs = new Map<number, { conversationId: string; inputs: readonly number[] }>();
  private readonly inputs = new Map<number, Set<number>>();

  constructor(private readonly ports: TaskBindingPorts) {}

  sizes(): BindingSizes {
    return { submissions: this.submissions.size, tasks: this.tasks.size, children: this.children.size, runs: this.runs.size };
  }

  submission(record: SubmissionRecord): void { this.submissions.set(record.id, record); }

  task(record: TaskRecord<unknown, unknown, unknown>): void {
    this.tasks.set(record.id, record);
    if (['aimo.worker_supervisor', 'aimo.worker', 'aimo.workflow_supervisor', 'aimo.workflow_node', 'aimo.canvas_fast', 'aimo.worker_batch', 'aimo.worker_batch_job'].includes(record.kind)) {
      const value = record.input as { run?: string; runId?: string; frozen?: { runId: string } };
      const run = value?.run ?? value?.runId ?? value?.frozen?.runId;
      if (run) this.ports.save(String(record.id), run);
    }
    if (record.owner !== undefined) {
      const group = this.children.get(record.owner) ?? new Set<number>();
      group.add(record.id);
      this.children.set(record.owner, group);
    }
  }

  live(conversationId: string, run: { taskId: number; inputs: readonly number[] }): void {
    this.forgetRun(run.taskId);
    this.runs.set(run.taskId, { conversationId, inputs: run.inputs });
    for (const input of run.inputs) {
      const owners = this.inputs.get(input) ?? new Set<number>();
      owners.add(run.taskId);
      this.inputs.set(input, owners);
    }
    this.bindRun(run.taskId);
  }

  publish(publication: CommitPublication): void {
    const changed = new Set<number>();
    const settledTasks: number[] = [];
    const settledSubmissions: number[] = [];
    for (const change of publication.changes) {
      if (change.type === 'submission') {
        this.submission(change.value);
        if (!['queued', 'placed'].includes(change.value.status)) settledSubmissions.push(change.value.id);
        for (const task of this.inputs.get(change.value.id) ?? []) changed.add(task);
      } else if (change.type === 'task') {
        this.task(change.value);
        changed.add(change.value.id);
        if (change.value.state.status === 'terminal') settledTasks.push(change.value.id);
      }
    }
    for (const change of publication.changes) {
      if (change.type !== 'document' || change.record.kind !== 'pi.live' || change.kind !== 'change') continue;
      const run = change.value.run as { taskId: number; inputs: number[] } | undefined;
      if (run) { this.live(String(change.conversationId), run); changed.add(run.taskId); }
    }
    for (const id of changed) { this.bindRun(id); this.bindTask(id); }
    for (const id of settledTasks) { this.forgetTask(id); this.forgetRun(id); }
    for (const id of settledSubmissions) this.submissions.delete(id);
  }

  recover(): void {
    for (const id of [...this.tasks.keys()]) this.bindTask(id);
    for (const [id, task] of this.tasks) if (task.state.status === 'terminal') this.forgetTask(id);
    for (const [id, submission] of this.submissions) if (!['queued', 'placed'].includes(submission.status)) this.submissions.delete(id);
  }

  private bindRun(id: number): void {
    const run = this.runs.get(id);
    if (!run) return;
    let binding = this.ports.read(String(id));
    for (const input of run.inputs) {
      if (binding) break;
      const submission = this.submissions.get(input);
      if (submission?.requestId) binding = this.ports.requestRun(run.conversationId, submission.requestId);
    }
    if (!binding) return;
    this.ports.save(String(id), binding);
    this.forgetRun(id);
    this.bindTask(id);
  }

  private bindTask(id: number): void {
    const queue = [id];
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]!;
      const task = this.tasks.get(current);
      let binding = this.ports.read(String(current));
      if (!binding && task?.owner !== undefined) binding = this.ports.read(String(task.owner));
      if (!binding) continue;
      this.ports.save(String(current), binding);
      const descendants = this.children.get(current);
      if (descendants) queue.push(...descendants);
      this.children.delete(current);
      this.forgetTask(current);
    }
  }

  private forgetTask(id: number): void {
    const owner = this.tasks.get(id)?.owner;
    this.tasks.delete(id);
    if (owner !== undefined) {
      const group = this.children.get(owner);
      group?.delete(id);
      if (!group?.size) this.children.delete(owner);
    }
  }

  private forgetRun(id: number): void {
    const run = this.runs.get(id);
    this.runs.delete(id);
    for (const input of run?.inputs ?? []) {
      const owners = this.inputs.get(input);
      owners?.delete(id);
      if (!owners?.size) this.inputs.delete(input);
    }
  }
}

export async function bindRuntimeTasks(harness: Harness, storage: Pick<Storage, 'scanSubmissions'>, ports: TaskBindingPorts): Promise<TaskBindingSubscription> {
  const bindings = new RuntimeTaskBindings(ports);
  const unsubscribe = harness.observeCommits({ advance: guardCommitObserver(harness, publication => bindings.publish(publication)), end() {} });
  try {
    await harness.commit(async tx => {
      let cursor: Cursor | undefined;
      do {
        const page = await storage.scanSubmissions({}, 100, cursor, BACKGROUND_CONTEXT);
        for (const record of page.items) if (['queued', 'placed'].includes(record.status)) bindings.submission(record);
        cursor = page.next;
      } while (cursor !== undefined);
      do {
        const page = await tx.scanTasks({}, 100, cursor);
        for (const record of page.items) if (record.state.status !== 'terminal') bindings.task(record);
        cursor = page.next;
      } while (cursor !== undefined);
      do {
        const page = await tx.scanConversations({}, 100, cursor);
        for (const conversation of page.items) {
          const live = await tx.doc(LiveDoc, conversation.id);
          if (live.run) bindings.live(String(conversation.id), live.run);
        }
        cursor = page.next;
      } while (cursor !== undefined);
    }, BACKGROUND_CONTEXT);
    bindings.recover();
    return Object.assign(() => unsubscribe.detach(), { sizes: () => bindings.sizes() });
  } catch (error) { unsubscribe.detach(); throw error; }
}
