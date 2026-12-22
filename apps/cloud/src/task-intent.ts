// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { ConversationWorkingSet, WorkingSetProposalRequest, DiscoveredTarget, ArtifactRef } from '@aimo/contracts';
import { targetIdentity } from './working-set.js';
export interface IntentRequirements { id: string; newDocuments: Array<'Rhino' | 'Grasshopper'>; ghParametric: boolean; }

/** Creation is authority: accept imperative clauses, not arbitrary mentions of new files. */
function compoundCreationKinds(request: string): IntentRequirements['newDocuments'] {
  let intent = request;
  // A standalone clause declining Grasshopper as a tool ("…还原. 不要使用gh，") is a medium choice, not a refusal to create
  // or execute, so it is removed before the conservative checks (run 252ba7f9 needed four scope confirmations when it
  // cancelled "请新建一个 Rhino 文档"). Only a whole clause is removed: in "别用gh新建GH文件" the negation governs the
  // creation and must stay. Every other negation of creation, use or execution still cancels the whole request.
  // The clause boundary goes with it and becomes '，', so the next clause still starts a clause for the creation patterns.
  intent = intent.replace(STANDALONE_NEGATED_GH, '，');
  if (/[?？]|讨论|解释|分析|检查|为什么|如何|假设|如果|是否|之前|先别|暂不|示例|例如|\b(?:explain|discuss|why|whether|if|before|unless|example)\b/i.test(intent)
    || /(?:不要|不能|不必|无需|不需要|别|不再|不)[^，,。；;\n]{0,24}(?:新建|创建|另建|使用|执行|操作)|\b(?:do not|don't|never)\s+(?:actually\s+)?(?:create|make|use|execute|run)\b/i.test(intent)) return [];
  // Quoted instructions and code are data, not affirmative user commands.
  const unquoted = intent.replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"|'[^']*'/g, ' ');
  const kinds: IntentRequirements['newDocuments'] = [];
  for (const clause of unquoted.split(/[，,。；;\n]/)) {
    const direct = /^(?:请|帮我|确认|同意)?\s*(?:新建|创建|另建)\s*(?:(?:一个|一份)\s*)?(?:(?:独立|全新|新|空白)的?\s*)*(rhino|grasshopper|gh)\s*(?:文件|文档)\s*(?=$|[，,。.!！]|并|然后|用于|用来|来|命名|重建|建模)/i.exec(clause.trim());
    const useNew = /^(?:请|帮我|确认|同意)?\s*(?:使用|用|在)\s*(?:(?:一个|一份)\s*)?(?:独立的?\s*)?(?:全新|新|空白)的?\s*(rhino|grasshopper|gh)\s*(?:文件|文档)\s*(?=$|中|内|里|上|来|重建|建模|复刻|生成|制作)/i.exec(clause.trim());
    const english = /^(?:please\s+)?(?:create|make|use)\s+(?:a\s+)?(?:(?:separate|independent)\s+)?(?:new|blank)\s+(rhino|grasshopper|gh)\s+(?:document|file)(?=$|[.!]|\s+(?:to|for|named|called|and)\b)/i.exec(clause.trim());
    const match = direct ?? useNew ?? english;
    if (match) kinds.push(/^rhino$/i.test(match[1]!) ? 'Rhino' : 'Grasshopper');
  }
  return [...new Set(kinds)];
}

export function inferRequirements(intent: string): Omit<IntentRequirements, 'id'> | undefined {
  if (/(只|仅)(讨论|分析|解释|规划)|不要执行|不执行/i.test(intent)) return undefined;
  const create = /^(?:请)?(?:新建|创建)(?:一个|一份|一对)?\s*(rhino|grasshopper|gh)(?:\s*(?:文件|文档))?(?:\s*(?:和|与|及|\+|and)\s*(rhino|grasshopper|gh)(?:\s*(?:文件|文档))?)?(?:[，,]\s*(?:再试一次|继续|重试))?[。.!！]?$/i.exec(intent.trim())
    ?? /^(?:please\s+)?(?:create|open|make)\s+(?:a\s+new\s+|new\s+|a\s+)?(rhino|grasshopper|gh)\s+(?:document|file)(?:\s+and\s+(?:a\s+)?(rhino|grasshopper|gh)\s+(?:document|file))?[.!]?$/i.exec(intent.trim());
  const newDocuments = create ? [...new Set([create[1], create[2]].filter(Boolean).map(kind => /^rhino$/i.test(kind!) ? 'Rhino' as const : 'Grasshopper' as const))] : compoundCreationKinds(intent);
  const ghParametric = /^(?:请|尝试|帮我)?\s*(?:用|使用|通过)\s*(gh|grasshopper)\s*(?:来)?(?:复刻|生成|创建|建模|重建|制作)/i.test(intent.trim()) || /^(?:please\s+)?use\s+(gh|grasshopper)\s+to\s+(?:build|model|recreate|generate)\b/i.test(intent.trim()) || /^继续(?:应用|使用)\s*(gh|grasshopper)并产出结果[。！!]?$/i.test(intent.trim()) || newDocuments.includes('Grasshopper') && /复刻|生成|建模|重建|制作|\b(?:build|model|recreate|reconstruct|generate)\b/i.test(intent);
  return newDocuments.length || ghParametric ? { newDocuments, ghParametric } : undefined;
}
const CONTINUE_COMMAND = /^(?:继续(?:完成任务|试一次|上述任务|上面的任务|(?:应用|使用)\s*(?:gh|grasshopper)并产出结果)?|再试一次|重试|重新测试上述任务|continue|try again)[。！!.]?$/iu;
/**
 * A continue command, optionally after one short readiness report ("已经打开rhino 8，继续", "Rhino is open, continue").
 * The report must be a bounded affirmative statement that a precondition is now met; anything else before the comma
 * (a question, a negation, new work, another document) is a new request, because a continuation inherits the chain's
 * inputs. The forms are enumerated rather than keyword-matched so "还没打开" or "打开另一个模型" never qualify.
 */
const READINESS_REPORT = [
  /^(?:好了|可以了|准备好了|ok|okay)$/iu,
  /^(?:rhino\s*\d*\s*)?(?:已经?|现在)?(?:打开|开|连接|连上|装好|启动|准备)(?:好了|好|了|上了)?(?:\s*rhino\s*\d*)?$/iu,
  /^(?:rhino\s*\d*\s+)?(?:is\s+)?(?:now\s+)?(?:open|opened|ready|connected|running|done)(?:\s+now)?$/iu,
];
export function isContinuation(intent: string): boolean {
  const text = intent.trim();
  if (CONTINUE_COMMAND.test(text)) return true;
  const split = /^([^，,。；;\n]{1,24})[，,]\s*(\S.*)$/u.exec(text);
  if (!split || !CONTINUE_COMMAND.test(split[2]!)) return false;
  const report = split[1]!.trim();
  return READINESS_REPORT.some(form => form.test(report));
}
export function equivalentScope(current: ConversationWorkingSet, change: WorkingSetProposalRequest): boolean {
  const entries = (values: ConversationWorkingSet['entries']) => values.map(entry => canonicalJson({ resource: entry.target ? targetIdentity(entry.target) : entry.artifactRef, role: entry.role, output: entry.outputTarget ? targetIdentity(entry.outputTarget) : null })).sort();
  return current.routingMode === change.routingMode && (current.deliveryMode ?? 'auto') === (change.deliveryMode ?? current.deliveryMode ?? 'auto') && canonicalJson(entries(current.entries)) === canonicalJson(entries(change.entries));
}

/** PNG/program output does not need an alternative modeling-medium approval. Never change authority here. */
export function redundantRhinoDeliveryPreference(current: ConversationWorkingSet, change: WorkingSetProposalRequest, ghParametricRequired: boolean): boolean {
  return !ghParametricRequired && (current.deliveryMode ?? 'auto') === 'auto' && change.deliveryMode === 'rhino_geometry'
    && change.expectedRevision === current.revision && equivalentScope(current, { ...change, deliveryMode: current.deliveryMode ?? 'auto' });
}

/** Only a whole, direct instruction is interpreted; names are taken from host observations. */
export function namedScopeAuthorized(current: ConversationWorkingSet, change: WorkingSetProposalRequest, intent: string, targets: DiscoveredTarget[], inputRefs: ArtifactRef[] = []): boolean {
  if (facadeScopeAuthorized(current, change, intent, targets, inputRefs)) return true;
  if (current.routingMode !== 'auto' || change.routingMode !== current.routingMode || change.expectedRevision !== current.revision || (change.deliveryMode ?? current.deliveryMode ?? 'auto') !== (current.deliveryMode ?? 'auto')) return false;
  const command = /^(?:请|please\s+)?(修改|编辑|读取|只读查看|输出到|edit|modify|read|inspect|output to)\s*[“"]?(.+?)[”"]?[。！!]?$/iu.exec(intent.trim());
  if (!command) return false;
  const role = ['输出到', 'output to'].includes(command[1]!.toLowerCase()) ? 'output' : ['读取', '只读查看', 'read', 'inspect'].includes(command[1]!.toLowerCase()) ? 'read' : 'edit';
  const matches = targets.filter(t => {
    const m = t.target.kind === 'host_handle' ? t.target.metadata : t.target.kind === 'host_selector' ? t.target : null;
    return t.availability === 'Ready' && m && ['RhinoDocument', 'GhDocument'].includes(m.scope) && t.displayName.replace(/\*$/, '') === command[2];
  });
  const identities = new Set(matches.map(t => targetIdentity(t.target))); if (identities.size !== 1) return false;
  const changed = change.entries.filter(entry => !current.entries.some(old => canonicalJson(old) === canonicalJson(entry)));
  if (changed.length !== 1 || changed[0]!.role !== role || !changed[0]!.target || !identities.has(targetIdentity(changed[0]!.target))) return false;
  const prior = current.entries.find(entry => entry.target && targetIdentity(entry.target) === targetIdentity(changed[0]!.target!));
  if (canonicalJson(prior?.outputTarget ?? null) !== canonicalJson(changed[0]!.outputTarget ?? null)) return false;
  return current.entries.every(old => change.entries.some(entry => canonicalJson(entry) === canonicalJson(old) || entry.entryId === old.entryId && old.target && targetIdentity(old.target) === targetIdentity(changed[0]!.target!)));
}

/** Direct named transfer instructions, with authority limited to the observed document and current inputs. */
function facadeScopeAuthorized(current: ConversationWorkingSet, change: WorkingSetProposalRequest, intent: string, targets: DiscoveredTarget[], inputRefs: ArtifactRef[]): boolean {
  if(current.routingMode!=='auto' || change.expectedRevision!==current.revision || current.deliveryMode==='gh_parametric' || !['auto','rhino_geometry'].includes(change.deliveryMode??'auto'))return false;
  if(/[?？]|不要|不能|不必|无需|不需要|别|暂不|先不|解释|分析|讨论|假设|如果|是否|例如|示例|grasshopper|\bgh\b|```/iu.test(intent))return false;
  const candidates=targets.filter(t=>t.availability==='Ready' && (t.target.kind==='host_selector'?t.target:t.target.kind==='host_handle'?t.target.metadata:null)?.scope==='RhinoDocument');
  const named=candidates.filter(t=>{
    const name=t.displayName.replace(/\*$/,'');
    const normalized=intent.trim().replace(/^(?:请|帮我)\s*/u,'');
    const start=/^(?:把|将|在)\s*[“「"]?/u.exec(normalized);if(!start)return false;
    const rest=normalized.slice(start[0].length);if(!rest.startsWith(name))return false;
    const suffix=rest.slice(name.length).replace(/^[”」"]/, '');
    return /^[\s的中里内]/u.test(suffix) || /^[左右]/u.test(suffix) ? /(?:应用|迁移|适配|复制|修改|添加|增加)/u.test(suffix) : false;
  });
  const identities=new Set(named.map(t=>targetIdentity(t.target)));if(identities.size!==1)return false;
  const identity=[...identities][0];
  const edits=change.entries.filter(e=>e.target);
  const changed=change.entries.filter(e=>!current.entries.some(old=>canonicalJson(old)===canonicalJson(e)));
  if(!changed.some(e=>e.target && targetIdentity(e.target)===identity && e.role==='edit'))return false;
  if(changed.some(e=>e.target ? e.role!=='edit' || targetIdentity(e.target)!==identity || !!e.outputTarget
    : e.role!=='reference' || !e.artifactRef || !inputRefs.some(ref=>canonicalJson(ref)===canonicalJson(e.artifactRef))))return false;
  if(edits.some(e=>e.target && targetIdentity(e.target)!==identity && !current.entries.some(old=>canonicalJson(old)===canonicalJson(e))))return false;
  return current.entries.every(old=>change.entries.some(e=>canonicalJson(e)===canonicalJson(old)));
}

/** Negated Grasshopper mentions ("不要使用gh") carry no GH requirement; any other mention leaves the medium to the user. */
const STANDALONE_NEGATED_GH = /(?:^|(?<=[，,。；;.!！\n\s]))(?:(?:不要|不用|不使用|别用|不需要|无需|不必|不能|避免)\s*(?:使用|用|通过)?\s*(?:gh|grasshopper)|(?:don't|do not|never|without)\s+(?:use\s+|using\s+)?(?:gh|grasshopper))\s*(?:$|[，,。；;.!！\n])/giu;
const withoutNegatedGh = (text: string): string => text.replace(/(?:不要|不用|不使用|别用|不需要|无需|不必|不能|避免)\s*(?:使用|用|通过)?\s*(?:gh|grasshopper)(?:\s*(?:来|做|建模|参数化))?|\b(?:don't|do not|never|without)\s+(?:use\s+|using\s+)?(?:gh|grasshopper)\b/giu, ' ');
export const mentionsGrasshopper = (text: string): boolean => /grasshopper|\bgh\b/iu.test(withoutNegatedGh(text));

/**
 * A direct, affirmative instruction to model in Rhino, e.g. "在rhino 中尝试建模…". Read as a whole request: a question,
 * an example or discussion, a prohibition anywhere in the text, a quoted instruction, a non-negated Grasshopper
 * mention or a new-document requirement means the text is not an authorization.
 */
export function rhinoModelingInstruction(intent: string): boolean {
  const text = intent.trim();
  if (/[?？]|吗|么$|是否|能否|可否|讨论|解释|分析|假设|如果|示例|例如|比如|只是|演示|先不|先别|暂不|不要执行|不执行|不要操作|不要修改|不改|不动|\b(?:explain|discuss|why|whether|if|example|instead|but\s+(?:do\s+not|don't)|do\s+not\s+(?:modify|change|edit|touch)|don't\s+(?:modify|change|edit|touch)|without\s+(?:modifying|changing|editing))\b/iu.test(text)) return false;
  if (/(?:不要|不能|不用|不需要|别|无需|不必|不在|不去)[^，,。；;\n]{0,8}rhino|\b(?:don't|do not|never|not)\s+(?:use\s+|in\s+)?rhino\b/iu.test(text)) return false;
  if (mentionsGrasshopper(text) || inferRequirements(text)) return false;
  // Quoted instructions and code are data, not affirmative user commands.
  const unquoted = text.replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"|'[^']*'/g, ' ');
  return /(?:^|[，,。；;\s])(?:请|帮我)?\s*(?:在|用|使用)\s*rhino\s*\d*\s*(?:中|里|内|上)?\s*(?:尝试|直接|来)?\s*(?:建模|重建|复刻|建立模型|制作模型|生成模型)/iu.test(' ' + unquoted)
    || /^(?:please\s+)?(?:model|rebuild|recreate)\b[^.?]{0,60}\bin rhino\b/iu.test(unquoted);
}

/**
 * The instruction of an ongoing task chain as authority for its first Rhino edit target: when a chain intent directly
 * asks to model in Rhino and exactly one Ready Rhino document is observed, associating that document for editing (and
 * the chain's own reference inputs) needs no second confirmation. Observation alone never authorizes: without the
 * instruction, with two candidates, another role, a changed delivery medium or a GH mention the user decides. The
 * authority is spent on one document: a working set that already holds a different edit or output target never
 * gains a second one here, whatever the current observation shows.
 */
export function chainInstructionAuthorized(current: ConversationWorkingSet, change: WorkingSetProposalRequest, chainIntents: string[], targets: DiscoveredTarget[], chainInputRefs: ArtifactRef[]): boolean {
  if (current.routingMode !== 'auto' || change.routingMode !== 'auto' || change.expectedRevision !== current.revision || current.deliveryMode === 'gh_parametric'
    || (change.deliveryMode ?? current.deliveryMode ?? 'auto') !== (current.deliveryMode ?? 'auto')) return false;
  if (!chainIntents.some(rhinoModelingInstruction) || chainIntents.some(intent => inferRequirements(intent) || mentionsGrasshopper(intent))) return false;
  const rhino = new Set(targets.filter(t => t.availability === 'Ready' && (t.target.kind === 'host_selector' ? t.target : t.target.kind === 'host_handle' ? t.target.metadata : null)?.scope === 'RhinoDocument').map(t => targetIdentity(t.target)));
  if (rhino.size !== 1) return false;
  const identity = [...rhino][0]!;
  // The resulting modification scope is exactly this one document: no other edit/output target before or after.
  if ([...current.entries, ...change.entries].some(entry => entry.target && entry.role !== 'read' && (targetIdentity(entry.target) !== identity || entry.outputTarget))) return false;
  const changed = change.entries.filter(entry => !current.entries.some(old => canonicalJson(old) === canonicalJson(entry)));
  const edits = changed.filter(entry => entry.target);
  if (edits.length !== 1 || edits[0]!.role !== 'edit' || targetIdentity(edits[0]!.target!) !== identity || edits[0]!.outputTarget) return false;
  if (changed.some(entry => !entry.target && (entry.role !== 'reference' || !entry.artifactRef || !chainInputRefs.some(ref => canonicalJson(ref) === canonicalJson(entry.artifactRef))))) return false;
  return current.entries.every(old => change.entries.some(entry => canonicalJson(entry) === canonicalJson(old)));
}

/**
 * Whether a request itself instructs a paid 3D model generation ("用tripo3d先生成一个轮廓", "生成一个三维模型", "text to 3D:").
 * Read as a whole request, conservatively: quoted text is data; a question (with or without a question mark), a
 * prohibition anywhere, and summarizing/translating/explaining contexts are not instructions. Only an affirmative
 * clause counts; anything else needs the person's confirmation.
 */
export function requestsModelGeneration(intent: string): boolean {
  const unquoted = intent.trim().replace(/```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/g, ' ');
  if (/[?？]|吗|么\s*$|是否|能否|可否|能不能|可不可以|要不要|会不会|如果|假设|讨论|解释|总结|翻译|引用|举例|例如|比如|\b(?:can|could|would|should|shall|may)\s+(?:you|i|we)\b|\b(?:whether|if|explain|summari[sz]e|translate|quote|example)\b/iu.test(unquoted)) return false;
  if (/不要|不用|别|不需要|无需|不必|避免|不许|禁止|\b(?:don't|do not|never|without|no)\b/iu.test(unquoted)) return false;
  // A provider name alone ("tripo 的价格", "介绍tripo") is not an instruction: the clause must generate something with it.
  return unquoted.split(/[，,。；;\n]/).some(clause => /(?:用|使用|通过|调用|让)\s*tripo\w*.{0,24}?(?:生成|建模|做|出)|tripo\w*\s*(?:来|先)?\s*(?:生成|建模)|(?:生成|做|建)(?:一个|个|一份)?\s*(?:3d|三维)(?:\s*(?:模型|网格|轮廓))?|(?:3d|三维)\s*(?:模型\s*)?生成|\b(?:text|image)[- ]?to[- ]?(?:3d|model)\b|\bgenerate\s+(?:a\s+)?3d\b|\b(?:use|with)\s+tripo\w*\b.{0,40}\b(?:generate|create|make|model)\b|\b(?:generate|create|make)\b.{0,40}\bwith\s+tripo/iu.test(clause));
}

/** A request that forbids (further) model generation: "不要再用tripo生成", "别生成三维模型", "stop generating with tripo". */
export function forbidsModelGeneration(intent: string): boolean {
  return /(?:不要|不用|别|不需要|无需|不必|不再|避免|禁止|停止)\s*(?:再)?\s*(?:用|使用|调用|通过)?\s*(?:tripo|(?:3d|三维)\s*(?:模型\s*)?生成|生成)|\b(?:don't|do not|never|no more|stop)\b.{0,24}\b(?:tripo|generat)/iu.test(intent);
}

/** The task chain's standing on paid generation, oldest request first: the latest request or prohibition wins. */
export function chainRequestsModelGeneration(intents: readonly string[]): boolean {
  let requested = false;
  for (const intent of intents) { if (forbidsModelGeneration(intent)) requested = false; else if (requestsModelGeneration(intent)) requested = true; }
  return requested;
}
