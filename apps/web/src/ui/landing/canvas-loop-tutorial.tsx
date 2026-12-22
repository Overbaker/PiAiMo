// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { pick } from '../../i18n.js';
import { Button } from '../button.js';
import { Dialog, DialogContent } from '../dialog.js';

const copy = pick({
  zh: { title: 'AiMo 画布 · 最小设计循环', close: '关闭教程', next: '下一步', previous: '上一步', restart: '重新查看', start: '用此示例开始设计',
    titles: ['需求与初稿', '截图与标注', '锚点与约束', '继续下一轮'],
    text: ['在底部输入需求。任务卡记录这次请求，旁边的成果卡保留初稿。', '左侧按钮可直接截图，也可用 Ctrl+V 粘贴。截图标题右键进入标注，物体与视角随图保留。', '结果和新参考可设为持久约束。锚点绑定目标与要求；“未验证”表示尚未核对。', '新要求、截图标注和约束一起用于下一轮。新结果仍留在同一画布，继续这个循环。'],
    paths: ['输入栏 → 任务卡 → 资料与成果', '截图标题右键 → 标注修改位置', '结果／参考卡右键 → 设为约束', '输入栏引用与约束 → 第二轮成果'],
    note: '真实 AiMo Web 示例画布 · 机器与模型结果为演示数据', setup: '开始前：右键创建工作区，绑定机器与 Rhino 文档。', constraint: '保存约束只记录要求，不会触发生成。', loading: '正在加载示例画布…', error: '示例画布未能加载，请关闭后重试。',
  },
  en: { title: 'AiMo canvas · A minimal design loop', close: 'Close tutorial', next: 'Next', previous: 'Previous', restart: 'Start again', start: 'Start with this example',
    titles: ['Brief and initial result', 'Capture and annotation', 'Anchors and constraints', 'The next iteration'],
    text: ['Enter a brief below. The task card records the request; its neighbouring resource card keeps the result.', 'Capture from the left toolbar or paste with Ctrl+V. Annotate from the capture header; objects and viewpoint stay attached.', 'Make the result and new reference persistent constraints. Anchors bind targets to requirements; Unverified means unchecked.', 'The new brief, annotations and constraints guide the next round. Its result stays on the same canvas for another iteration.'],
    paths: ['Input → task card → resource', 'Capture header context menu → Mark changes', 'Result/reference context menu → Set as constraint', 'Input references and constraints → round 2'],
    note: 'Actual AiMo Web example canvas · Simulated machine and model results', setup: 'Before starting: create a workspace from the context menu and connect a machine and Rhino document.', constraint: 'Saving constraints records requirements without generating a design.', loading: 'Loading the example canvas…', error: 'The example canvas could not load. Close and try again.',
  },
});
const targets = [
  ['生成一栋围合庭院的四层建筑。', '庭院方案 · 初步结果.svg'],
  ['capture.png', '@capture-button'],
  ['保留庭院布局', '立面参考.png'],
  ['按标记降低临街一侧两层，保留庭院布局，并按参考加入竖向遮阳。', '庭院方案 · 优化结果.svg'],
];

/** Actual product DOM, frozen in one overview. Only the numbered highlights change. */
export default function CanvasLoopTutorial({ onClose, onStart, sceneUrl = '/canvas-tutorial/scene.html', sceneHtml }: {
  onClose(): void; onStart(): void; sceneUrl?: string; sceneHtml?: string;
}) {
  const [documentHtml, setDocumentHtml] = useState(sceneHtml ?? '');
  const [active, setActive] = useState(0), [loaded, setLoaded] = useState(0), [error, setError] = useState(false);
  const [stage, setStage] = useState<HTMLDivElement | null>(null), [size, setSize] = useState({ width: 1000, height: 625 });
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (sceneHtml) { setDocumentHtml(sceneHtml); return; }
    const abort = new AbortController();
    void fetch(sceneUrl, { signal: abort.signal }).then(response => { if (!response.ok) throw Error('scene unavailable'); return response.text(); }).then(setDocumentHtml).catch(error => { if (error.name !== 'AbortError') setError(true); });
    return () => abort.abort();
  }, [sceneUrl, sceneHtml]);
  useEffect(() => { if (!stage) return; const resize = () => setSize({ width: stage.clientWidth, height: stage.clientHeight }); resize(); const observer = new ResizeObserver(resize); observer.observe(stage); return () => observer.disconnect(); }, [stage]);
  useEffect(() => {
    if (!loaded) return;
    const doc = frame.current?.contentDocument; if (!doc) return;
    doc.querySelectorAll('[data-tutorial-active]').forEach(node => node.removeAttribute('data-tutorial-active'));
    doc.querySelectorAll('[data-tutorial-number]').forEach(node => node.remove());
    let count = 0;
    for (const label of targets[active]!) {
      const card = Array.from(doc.querySelectorAll<HTMLElement>('.design-resource-card')).find(node => node.getAttribute('aria-label') === label);
      const node = label === '@capture-button' ? doc.querySelector<HTMLElement>('button[aria-label="截取 Rhino 视图"]') : card?.closest<HTMLElement>('.react-flow__node'); if (!node) continue;
      node.setAttribute('data-tutorial-active', 'true');
      const badge = doc.createElement('span'); badge.setAttribute('data-tutorial-number', String(active + 1)); badge.textContent = String(active + 1); node.append(badge); count++;
    }
    setError(count !== targets[active]!.length);
  }, [active, loaded]);
  const scale = Math.min(size.width / 1440, size.height / 900);
  const load = () => {
    const doc = frame.current?.contentDocument; if (!doc) { setError(true); return; }
    const style = doc.createElement('style');style.textContent = `
      .react-flow__node{opacity:.25!important}[data-tutorial-active]{opacity:1!important;outline:5px solid var(--md-sys-color-primary);outline-offset:6px;border-radius:12px}
      button[data-tutorial-active]{position:relative}
      [data-tutorial-number]{position:absolute;left:-26px;top:-30px;width:48px;height:48px;display:grid;place-items:center;background:var(--md-sys-color-primary);color:var(--md-sys-color-on-primary);border-radius:50%;font:700 28px sans-serif;z-index:100}
    `;doc.head.append(style);setLoaded(value => value + 1);
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent title={copy.title} closeLabel={copy.close} size="lg" className="w-[min(1600px,calc(100vw-24px))]">
    <style>{`.canvas-guide-layout{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:18px;align-items:start}.canvas-guide-stage{position:relative;width:100%;aspect-ratio:1.6;max-height:calc(100vh - 200px);overflow:hidden;border:1px solid var(--md-sys-color-outline-variant);border-radius:16px;background:var(--md-sys-color-surface)}.canvas-guide-note{padding:20px;border:1px solid var(--md-sys-color-primary);border-radius:16px}.canvas-guide-note p{font-size:14px;line-height:1.8}.canvas-guide-note h2{font-size:20px;line-height:1.5}.canvas-guide-nav{display:flex;gap:7px;margin-bottom:16px}.canvas-guide-nav button{width:36px;height:36px;border-radius:50%;border:1px solid var(--md-sys-color-outline-variant);background:var(--md-sys-color-surface);color:var(--md-sys-color-on-surface);cursor:pointer}.canvas-guide-nav button[aria-pressed=true]{background:var(--md-sys-color-primary);color:var(--md-sys-color-on-primary)}@media(max-width:700px){.canvas-guide-layout{display:flex;flex-direction:column}.canvas-guide-note{order:-1;width:100%;box-sizing:border-box}.canvas-guide-stage{min-height:260px}}`}</style>
    <p className="mb-3 mt-1 text-sm text-muted-foreground">{copy.setup}</p>
    <div className="canvas-guide-layout" data-canvas-guide>
      <div ref={setStage} className="canvas-guide-stage" data-canvas-guide-stage>
        {documentHtml && <iframe ref={frame} title="AiMo Web 示例画布" srcDoc={documentHtml} sandbox="allow-same-origin" tabIndex={-1} onLoad={load} className="pointer-events-none absolute border-0" style={{ width:1440,height:900,transformOrigin:'0 0',transform:`scale(${scale})`,left:(size.width-1440*scale)/2,top:(size.height-900*scale)/2 }} />}
        {(!loaded || error) && <div role={error?'alert':'status'} className="absolute inset-0 flex items-center justify-center bg-background">{error?copy.error:copy.loading}</div>}
      </div>
      <aside className="canvas-guide-note" data-loop-explanation aria-live="polite">
        <nav className="canvas-guide-nav" aria-label={copy.title}>{copy.titles.map((title,index)=><button key={title} type="button" aria-label={`${index+1}. ${title}`} aria-pressed={active===index} onClick={()=>setActive(index)}>{index+1}</button>)}</nav>
        <h2>{copy.titles[active]}</h2><p>{copy.text[active]}</p><p className="text-primary">{copy.paths[active]}</p>{active===2&&<p>{copy.constraint}</p>}
        <div className="mt-5 flex gap-2"><Button disabled={active===0} onClick={()=>setActive(active-1)}>{copy.previous}</Button><Button onClick={()=>setActive((active+1)%4)}>{active===3?copy.restart:copy.next}</Button></div>
      </aside>
    </div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="m-0 text-xs text-muted-foreground">{copy.note}</p><Button onClick={onStart}>{copy.start}</Button></div>
  </DialogContent></Dialog>;
}
