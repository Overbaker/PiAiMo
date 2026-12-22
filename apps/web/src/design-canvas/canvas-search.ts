// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { canvasSearchText } from './canvas-search.text.js';
import type { WorkflowSearchMatch, WorkflowSearchResult } from './workflow-search.js';
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';

type SearchItem = { id: string; title: string; details?: string[] };

/** Search the current level without loading or executing referenced modules. */
export function CanvasSearch({ items, select, searchProject, openMatch }: { items: SearchItem[]; select(id: string): void; searchProject?(query: string, signal: AbortSignal): Promise<WorkflowSearchResult>; openMatch?(match: WorkflowSearchMatch): void }) {
  const [query, setQuery] = useState(''), [limit, setLimit] = useState(30);
  const [projectResults, setProjectResults] = useState<WorkflowSearchResult>(), [searching, setSearching] = useState(false), [error, setError] = useState('');
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const changeQuery = (value: string) => { pending.current?.abort(); setQuery(value); setLimit(30); setProjectResults(undefined); setSearching(false); setError(''); };
  const searchAll = async () => {
    if (!searchProject) return;
    pending.current?.abort(); const abort = new AbortController(); pending.current = abort;
    setSearching(true); setError(''); setProjectResults(undefined);
    try { const result = await searchProject(query, abort.signal); if (!abort.signal.aborted) setProjectResults(result); }
    catch (error) { if (!abort.signal.aborted) setError(error instanceof Error ? errorMessage(error) : canvasSearchText.failed); }
    finally { if (!abort.signal.aborted) setSearching(false); }
  };
  const flow = useReactFlow();
  const matches = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return text ? items.filter(item => [item.title, ...(item.details ?? [])].some(value => value.toLocaleLowerCase().includes(text))) : [];
  }, [items, query]);
  const locate = (id: string) => { select(id); void flow.fitView({ nodes: [{ id }], includeHiddenNodes: true, maxZoom: 1, padding: .3 }); };
  return h('section', { className: 'design-relations', 'aria-label': canvasSearchText.findObjects },
    h('input', { type: 'search', 'aria-label': canvasSearchText.searchLevel, placeholder: canvasSearchText.placeholder, value: query,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => { changeQuery(event.target.value); },
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Escape') changeQuery(''); if (event.key === 'Enter' && matches.length === 1) { event.preventDefault(); locate(matches[0]!.id); } },
    }),
    searchProject && h('button', { disabled: !query.trim() || searching, onClick: () => void searchAll() }, searching ? canvasSearchText.searchingProject : canvasSearchText.searchProject),
    error && h('p', { role: 'alert' }, error),
    projectResults && h('div', {}, h('small', { role: 'status' }, projectResults.incomplete ? canvasSearchText.incomplete : canvasSearchText.projectMatches(projectResults.matches.length)), h('ul', { 'aria-label': canvasSearchText.projectResults }, ...projectResults.matches.map((match, index) => h('li', { key: index }, h('button', { onClick: () => openMatch?.(match) }, match.title), h('small', {}, match.breadcrumbs.join(' › ')))))),
    query.trim() && h('div', {}, h('small', { role: 'status' }, canvasSearchText.matches(matches.length)),
      h('ul', { 'aria-label': canvasSearchText.canvasResults }, ...matches.slice(0, limit).map(item => h('li', { key: item.id }, h('button', { onClick: () => locate(item.id) }, item.title), h('small', {}, item.details?.slice(0, 2).join(' · '))))),
      matches.length > limit && h('button', { onClick: () => setLimit(value => value + 30) }, canvasSearchText.showMore)),
  );
}
