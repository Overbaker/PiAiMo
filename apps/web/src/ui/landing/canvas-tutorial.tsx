// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import type { Replayer } from '@rrweb/replay';
import { locale, pick } from '../../i18n.js';
import { Button } from '../button.js';
import { Dialog, DialogContent } from '../dialog.js';
import { tutorialSteps, TUTORIAL_CLIP_SPEED, type TutorialBox, type TutorialCue, type TutorialStep, type TutorialTip } from './tutorial-steps.js';
import { tutorialNarration, narrationAt, type TutorialNarration } from './tutorial-narration.js';
import { resolveTutorialTarget, tutorialCamera } from './tutorial-focus.js';

const copy = pick({
  zh: {
    title: '从体量到立面 · 5 步教程', close: '关闭教程',
    action: '播放本段', replay: '再看一次', pause: '暂停示范', previous: '上一步', next: '下一步', finish: '完成教程', start: '使用此示例开始设计',
    loading: '正在加载操作画面…', error: '操作画面未能加载，请重试。', retry: '重试', targetError: '未能定位当前操作，请重试。',
    stepsLabel: '教程步骤', operations: '本步操作顺序', canvas: 'AiMo 呈现视图回放',
    overview: '查看全画布', focus: '放大操作区域', click: '点击这里', context: '在这里右键', double: '在这里双击', input: '在这里输入', keys: '点此处后按 Ctrl+V', look: '看这里',
    guide: '', playing: '播放中', done: '',
    note: '演示模式 · 不会操作真实模型', operation: (n: number, total: number) => `操作 ${n} / ${total}`,
  },
  en: {
    title: 'From massing to facade · 5-step tutorial', close: 'Close tutorial',
    action: 'Play chapter', replay: 'Show again', pause: 'Pause demo', previous: 'Previous', next: 'Next', finish: 'Finish tutorial', start: 'Start with this example',
    loading: 'Loading the action…', error: 'The action could not load. Please retry.', retry: 'Retry', targetError: 'The action target could not be located. Please retry.',
    stepsLabel: 'Tutorial steps', operations: 'Operations in this step', canvas: 'AiMo presentation view replay',
    overview: 'See full canvas', focus: 'Focus on the action', click: 'Click here', context: 'Right-click here', double: 'Double-click here', input: 'Type here', keys: 'Click, then Ctrl+V', look: 'Look here',
    guide: '', playing: 'Playing', done: '',
    note: 'Demo mode · No real model is modified', operation: (n: number, total: number) => `Action ${n} / ${total}`,
  },
});
type Recording = { schemaVersion: number; viewport: { width: number; height: number }; duration: number; cues: TutorialCue[]; events: ConstructorParameters<typeof Replayer>[0] };

/** Ordered operations over the actual product DOM. Target geometry is measured after every seek. */
export default function CanvasTutorial({ onClose, onStart, recordingUrl = '/tutorials/canvas-loop.dom.json', stylesheetUrl = '/tutorial-replay-vendor.css' }: { onClose(): void; onStart(): void; recordingUrl?: string; stylesheetUrl?: string }) {
  const [mount, setMount] = useState<HTMLDivElement | null>(null), [stage, setStage] = useState<HTMLDivElement | null>(null);
  const player = useRef<Replayer | null>(null), selectedTip = useRef<TutorialTip | null>(null), clip = useRef<{ end: number } | null>(null);
  const narration = useRef(new Map<string, TutorialNarration[]>());
  const activeNarration = useRef<TutorialNarration | undefined>(undefined);
  const [caption, setCaption] = useState('');
  const [cameraKind, setCameraKind] = useState<'control' | 'image' | 'point'>('control');
  const chapter = useRef<TutorialStep | null>(null);
  const detailMode = useRef(false);
  const restart = useRef<(at: number, play?: boolean) => void>(() => {});
  const measure = useRef<() => void>(() => {}), timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [steps, setSteps] = useState<TutorialStep[]>([]), [stepIndex, setStepIndex] = useState(0), [tipIndex, setTipIndex] = useState(0);
  const [error, setError] = useState(false), [targetError, setTargetError] = useState(false), [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [details, setDetails] = useState(false);
  const [overview, setOverview] = useState(false), [size, setSize] = useState({ width: 800, height: 520 });
  const [target, setTarget] = useState<TutorialBox | null>(null), [demoContext, setDemoContext] = useState<TutorialBox | null>(null);
  const step = steps[stepIndex], tip = step?.tips[tipIndex], ready = !!tip && !!target && !targetError && !error;

  const locate = () => {
    for (const timer of timers.current) clearTimeout(timer); timers.current = [];
    setTarget(null); setTargetError(false);
    const current = selectedTip.current;
    for (const delay of [0, 60, 180, 400, 900, 1800, 3000]) timers.current.push(setTimeout(() => {
      if (selectedTip.current !== current || !current) return;
      const document = player.current?.iframe.contentDocument;
      const box = document ? resolveTutorialTarget(document, current.target) : null;
      if (box) { setTarget(box); setTargetError(false); }
      else if (delay === 3000) setTargetError(true);
    }, delay));
  };
  measure.current = locate;

  useEffect(() => {
    if (!mount) return;
    const abort = new AbortController(); let disposed = false, interval: number | undefined;
    setError(false); setSteps([]); clip.current = null; selectedTip.current = null; setPhase('ready');
    void Promise.all([
      fetch(recordingUrl, { signal: abort.signal }).then(response => { if (!response.ok) throw Error('recording unavailable'); return response.json() as Promise<Recording>; }),
      import('@rrweb/replay'),
    ]).then(([data, { Replayer }]) => {
      if (disposed) return;
      if (data.schemaVersion !== 1 || data.events.length < 2 || !Number.isFinite(data.duration) || data.duration <= 0 || data.duration > 600000 || data.viewport.width !== 1440 || data.viewport.height !== 900) throw Error('invalid recording');
      const prepared = tutorialSteps(data, locale), initial = prepared[0]!.tips[0]!;
      narration.current = new Map(prepared.map(item => [item.id, tutorialNarration(item, data.cues, locale)]));
      const syncNarration = (time: number) => {
        if (detailMode.current) return undefined;
        const beat = narrationAt(narration.current.get(chapter.current?.id ?? '') ?? [], time);
        if (beat && activeNarration.current !== beat) {
          activeNarration.current = beat; setCaption(beat.text);
          player.current?.setConfig({ speed: (beat.end - beat.start) / beat.durationMs });
        }
        return beat;
      };
      const followContext = () => {
        const replay = player.current;
        const beat = replay ? syncNarration(replay.getCurrentTime()) : undefined;
        const active = selectedTip.current;
        const contexts = beat?.focus ?? [active?.demoContext ?? active?.target];
        const document = replay?.iframe.contentDocument;
        if (!document) return;
        for (const context of contexts) {
          if (!context) continue;
          const box = resolveTutorialTarget(document, context);
          if (!box) continue;
          setCameraKind(context.point ? 'point' : context.within === 'img' ? 'image' : 'control');
          setDemoContext(previous => previous && Math.abs(previous.x - box.x) + Math.abs(previous.y - box.y) + Math.abs(previous.width - box.width) + Math.abs(previous.height - box.height) < 1 ? previous : box);
          break;
        }
      };
      const finish = () => {
        const replay = player.current; if (disposed || !clip.current || !replay) return;
        clip.current = null; replay.pause(); followContext(); setPhase('done');
      };
      restart.current = (at, play = false) => {
        if (disposed) return;
        const previous = player.current; player.current = null; previous?.destroy();
        try {
          // Fresh DOM/mirrors also prevent stale Radix menus after repeated backward seeks.
          const replay = new Replayer(structuredClone(data.events), { root: mount, speed: TUTORIAL_CLIP_SPEED, skipInactive: false, mouseTail: false, triggerFocus: false, pauseAnimation: true, showWarning: false, UNSAFE_replayCanvas: false, useVirtualDom: false, insertStyleRules: ['*, *::before, *::after { animation: none !important; }'] });
          player.current = replay; replay.iframe.title = copy.canvas; replay.iframe.tabIndex = -1; replay.iframe.style.border = '0';
          replay.on('finish', () => { if (player.current === replay) finish(); });
          activeNarration.current = undefined; syncNarration(at);
          if (play) replay.play(at); else replay.pause(at);
        } catch {
          player.current?.destroy(); player.current = null; mount.replaceChildren(); clip.current = null; setError(true); setPhase('ready');
        }
      };
      chapter.current = prepared[0]!; selectedTip.current = initial; restart.current(initial.at);
      setStepIndex(0); setTipIndex(0); setOverview(false); setSteps(prepared); measure.current();
      // This interval reads only the current player, never a destroyed instance.
      interval = window.setInterval(() => { const replay = player.current; if (clip.current && replay) { followContext(); if (replay.getCurrentTime() >= clip.current.end) finish(); } }, 32);
    }).catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; abort.abort(); clearInterval(interval); for (const timer of timers.current) clearTimeout(timer); clip.current = null; selectedTip.current = null; restart.current = () => {}; player.current?.destroy(); player.current = null; };
  }, [attempt, recordingUrl, mount]);

  useEffect(() => {
    if (!stage) return;
    const resize = () => setSize({ width: stage.clientWidth, height: stage.clientHeight });
    resize(); const observer = new ResizeObserver(resize); observer.observe(stage); return () => observer.disconnect();
  }, [stage]);
  useEffect(() => {
    const hidden = () => { if (document.hidden && clip.current) { clip.current = null; if (selectedTip.current) restart.current(selectedTip.current.at); setPhase('ready'); measure.current(); } };
    document.addEventListener('visibilitychange', hidden); return () => document.removeEventListener('visibilitychange', hidden);
  }, []);

  const select = (index: number, operation = 0) => {
    const next = steps[index]?.tips[operation]; if (!next || !player.current) return;
    clip.current = null; chapter.current = steps[index]!; selectedTip.current = next; restart.current(next.at);
    setDemoContext(null); setPhase('ready'); setStepIndex(index); setTipIndex(operation); setOverview(false); locate();
  };
  const next = () => { if (!step) return; if (details && tipIndex < step.tips.length - 1) select(stepIndex, tipIndex + 1); else if (stepIndex < steps.length - 1) select(stepIndex + 1, 0); else onClose(); };
  const previous = () => { if (details && tipIndex > 0) select(stepIndex, tipIndex - 1); else if (stepIndex > 0) select(stepIndex - 1, 0); };
  const showAction = () => {
    if (!tip || !player.current) return;
    for (const timer of timers.current) clearTimeout(timer);
    if (clip.current) { clip.current = null; player.current.pause(); setPhase('done'); return; }
    const range = details ? tip.clip : step?.clip ?? tip.clip;
    setDemoContext(null); clip.current = { end: range.end }; restart.current(range.start, true); setPhase('playing');
  };
  const camera = tutorialCamera(size.width, size.height, phase !== 'ready' && demoContext ? demoContext : target, overview, phase !== 'ready' ? cameraKind : tip?.target.point ? 'point' : (phase !== 'ready' && tip?.demoContext?.within === 'img') || tip?.target.within === 'img' ? 'image' : 'control');
  const hit = target && { x: target.x * camera.scale + camera.x - 7, y: target.y * camera.scale + camera.y - 7, width: target.width * camera.scale + 14, height: target.height * camera.scale + 14 };
  const marker = hit && { x: Math.max(10, Math.min(size.width - 210, hit.x + hit.width / 2 - 100)), y: hit.y > 62 ? hit.y - 54 : Math.min(size.height - 44, hit.y + hit.height + 18), above: hit.y > 62 };
  const markerText = tip ? copy[tip.action] : '';
  const last = stepIndex === steps.length - 1 && (!details || tipIndex === (step?.tips.length ?? 0) - 1);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent title={copy.title} closeLabel={copy.close} size="lg" className="w-[min(1320px,calc(100vw-24px))]">
      <link rel="stylesheet" href={stylesheetUrl} />
      <style>{'.aimo-tutorial-scene[data-playing="false"] .replayer-mouse{opacity:0}.aimo-tutorial-scene .replayer-mouse{width:22px;height:22px}'}</style>
      <nav aria-label={copy.stepsLabel} className="mb-4 grid grid-cols-5 gap-1">
        {steps.map((item, index) => <Button key={item.id} className="h-auto min-w-0 flex-col gap-0 px-1 py-2 sm:flex-row sm:gap-2" variant={stepIndex === index ? 'default' : 'ghost'} aria-current={stepIndex === index ? 'step' : undefined} onClick={() => select(index, 0)}><span>{index + 1}.</span><span className="max-w-full truncate">{item.shortTitle}</span></Button>)}
      </nav>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div>
          <div ref={setStage} data-tutorial-step={step?.id} data-tutorial-operation={tip?.id} data-tutorial-operation-index={tipIndex} data-tutorial-phase={phase} data-tutorial-frame={tip?.at} className="relative h-[min(36vh,320px)] min-h-[220px] lg:h-[min(52vh,540px)] w-full overflow-hidden rounded-2xl border border-border bg-background" aria-label={copy.canvas}>
            <div className="pointer-events-none absolute left-0 top-0 origin-top-left" style={{ width: 1440, height: 900, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
              <div ref={setMount} className="aimo-tutorial-scene" data-playing={phase === 'playing'} aria-hidden="true" />
            </div>
            {ready && hit && marker && phase === 'ready' && (details || tip.action !== 'input') && <>
              {!overview && [
                { left: 0, top: 0, width: size.width, height: Math.max(0, hit.y) },
                { left: 0, top: hit.y + hit.height, width: size.width, height: Math.max(0, size.height - hit.y - hit.height) },
                { left: 0, top: hit.y, width: Math.max(0, hit.x), height: hit.height },
                { left: hit.x + hit.width, top: hit.y, width: Math.max(0, size.width - hit.x - hit.width), height: hit.height },
              ].map((area, index) => <div key={index} className="pointer-events-none absolute backdrop-blur-[1px]" style={area} />)}
              <div data-tutorial-spotlight className="pointer-events-none absolute rounded-lg border-[3px] border-primary" style={{ left: hit.x, top: hit.y, width: hit.width, height: hit.height, boxShadow: overview ? 'none' : '0 0 0 9999px color-mix(in srgb, var(--md-sys-color-scrim) 45%, transparent)' }} />
              <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true"><defs><marker id="tutorial-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="var(--md-sys-color-primary)" /></marker></defs><line x1={marker.x + 100} y1={marker.y + (marker.above ? 36 : 0)} x2={hit.x + hit.width / 2} y2={marker.above ? hit.y - 4 : hit.y + hit.height + 4} stroke="var(--md-sys-color-primary)" strokeWidth="3" markerEnd="url(#tutorial-arrow)" /></svg>
              <div data-tutorial-pointer className="pointer-events-none absolute box-border flex h-9 w-[200px] items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-lg" style={{ left: marker.x, top: marker.y }}>{details ? markerText : tip.action === 'context' ? (locale === 'zh' ? '右键菜单' : 'Context menu') : (locale === 'zh' ? 'Rhino 截图' : 'Rhino capture')}</div>
              {tip.action !== 'look' && <button type="button" aria-label={`${copy.action}：${tip.label}`} data-tutorial-hotspot onClick={event => { if (tip.action !== 'double' || event.detail === 0) showAction(); }} onDoubleClick={() => { if (tip.action === 'double') showAction(); }} onContextMenu={event => { event.preventDefault(); if (tip.action === 'context') showAction(); }} className="absolute cursor-pointer rounded-lg border-0 bg-transparent focus-visible:ring-4 focus-visible:ring-primary" style={{ left: hit.x, top: hit.y, width: hit.width, height: hit.height }} />}
            </>}
            {(!tip || error || targetError || (!target && phase === 'ready')) && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 p-4 text-center" role={error || targetError ? 'alert' : 'status'}><span>{error ? copy.error : targetError ? copy.targetError : copy.loading}</span>{(error || targetError) && <Button onClick={() => targetError ? locate() : setAttempt(value => value + 1)}>{copy.retry}</Button>}</div>}
          </div>
          {!details && <p data-tutorial-caption data-narration-id={activeNarration.current?.id} aria-live="polite" className="pointer-events-none mb-0 mt-2 flex min-h-[56px] items-center rounded-lg border-l-2 border-primary bg-secondary/50 px-4 py-2 text-sm leading-relaxed text-foreground">{caption}</p>}
          <div className="mt-2 flex items-center justify-between gap-2"><p role="status" className="m-0 text-xs text-muted-foreground">{phase === 'playing' ? copy.playing : phase === 'done' ? copy.done : copy.guide}</p><Button variant="ghost" size="sm" disabled={!ready} onClick={() => setOverview(value => !value)}>{overview ? copy.focus : copy.overview}</Button></div>
        </div>
        <aside aria-label={copy.operations} className="rounded-2xl border border-border bg-card p-4 text-card-foreground">
          <p className="m-0 text-xs font-semibold tracking-wide text-primary">{details ? copy.operation(tipIndex + 1, step?.tips.length ?? 0) : `${stepIndex + 1} / ${steps.length}`}</p>
          <h2 className="mb-2 mt-3 text-xl font-semibold leading-snug" aria-live="polite">{(details ? tip?.label : step?.title) ?? copy.loading}</h2>
          <p className="mb-3 mt-0 text-sm leading-relaxed">{details ? tip?.text : step?.description}</p>
          {details && !!tip?.keys.length && <div className="mb-4 flex gap-1">{tip.keys.map(key => <kbd key={key} className="rounded border border-border bg-secondary px-2 py-1 font-mono text-sm text-secondary-foreground">{key}</kbd>)}</div>}
          <Button variant="ghost" size="sm" onClick={() => { detailMode.current = !details; setDetails(!details); select(stepIndex, 0); }}>{details ? (locale === 'zh' ? '收起细节' : 'Hide details') : (locale === 'zh' ? '操作细节' : 'Action details')}</Button>
          {details && <ol className="m-0 hidden list-none space-y-1 border-t border-border p-0 pt-3 lg:block">{step?.tips.map((item, index) => <li key={item.id}><button type="button" aria-current={index === tipIndex ? 'step' : undefined} onClick={() => select(stepIndex, index)} className={`flex w-full cursor-pointer items-start gap-2 rounded-lg border-0 px-2 py-2 text-left text-sm ${index === tipIndex ? 'bg-secondary font-semibold text-secondary-foreground' : 'bg-transparent text-muted-foreground hover:bg-accent'}`}><span className="font-mono">{index + 1}.</span><span>{item.label}</span></button></li>)}</ol>}
        </aside>
      </div>
      <div className="sticky bottom-0 z-30 mt-4 border-t border-border bg-card pt-3 lg:static">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="default" disabled={!ready} onClick={showAction}>{phase === 'playing' ? copy.pause : phase === 'done' ? copy.replay : copy.action}</Button>
        <div className="flex gap-2"><Button className="h-10 min-w-[80px] px-3 text-sm" disabled={!ready || (stepIndex === 0 && tipIndex === 0)} onClick={previous}>{copy.previous}</Button><Button variant="default" className="h-10 min-w-[100px] px-4 text-sm" disabled={!ready} onClick={next}>{last ? copy.finish : copy.next}</Button></div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="m-0 text-xs text-muted-foreground">{copy.note}</p><Button variant="ghost" onClick={onStart}>{copy.start}</Button></div>
      </div>
    </DialogContent>
  </Dialog>;
}
