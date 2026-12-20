'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RecordingController, type RecordingView } from '@/lib/recording/recordingController';
import type { LocalDraft } from '@/lib/draftStorage';
import { MAX_INPUT_LENGTH } from '@/shared/noteOperation';

export function RecordingCapture({ userId, onClose, onSubmit }: {
  userId: string; onClose: () => void; onSubmit: (draft: LocalDraft, rect: DOMRect | null) => void;
}) {
  const controller = useRef<RecordingController | null>(null);
  const root = useRef<HTMLElement>(null);
  const [view, setView] = useState<RecordingView | null>(null);
  const [issue, setIssue] = useState('');
  const [confirmExit, setConfirmExit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const liveText = useRef<HTMLDivElement>(null);
  const followText = useRef(true);
  const close = useCallback(() => {
    controller.current?.cancelRetry();
    void controller.current?.pause().then(() => setConfirmExit(true));
  }, []);
  useEffect(() => {
    const instance = new RecordingController(userId, setView);
    controller.current = instance;
    void instance.initialize().then(() => {
      if (!instance.state.recovered) return instance.resume();
    }).catch(() => setIssue('录音草稿或本机存储暂不可用，可能有其他页面正在录音。请关闭其他录音页面后重新打开。'));
    const previousFocus = document.activeElement;
    const visibility = () => { if (document.hidden) void instance.pause(); };
    const leave = (event: BeforeUnloadEvent) => {
      if (instance.state.session.submission === 'unsubmitted') { event.preventDefault(); event.returnValue = ''; }
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === 'Tab') {
        const elements = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),textarea:not(:disabled),[tabindex="0"]') ?? [])]
          .filter(element => !element.closest('[inert]'));
        if (!elements?.length) return;
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('beforeunload', leave); document.addEventListener('visibilitychange', visibility);
    root.current?.focus();
    return () => {
      controller.current = null;
      void instance.dispose();
      window.removeEventListener('keydown', keyboard, true); window.removeEventListener('beforeunload', leave);
      document.removeEventListener('visibilitychange', visibility);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [userId, close]);
  const review = view?.capture === 'review';
  const busy = !view || submitting || ['requesting_permission', 'stopping_segment'].includes(view.capture);
  const recording = view?.capture === 'recording';
  const retrying = view?.recognition === 'retrying';
  const minutes = Math.floor((view?.elapsedMs ?? 0) / 60000);
  const seconds = Math.floor((view?.elapsedMs ?? 0) / 1000) % 60;
  useEffect(() => {
    const element = liveText.current;
    if (element && followText.current) element.scrollTop = element.scrollHeight;
  }, [view?.session.editorText, view?.interim]);
  async function submit() {
    if (!controller.current || submitting) return;
    setSubmitting(true); setIssue('');
    try {
      const draft = await controller.current.freeze();
      onSubmit(draft, root.current?.getBoundingClientRect() ?? null);
    } catch {
      setIssue(`无法提交。请确认文字有实质内容且不超过 ${MAX_INPUT_LENGTH} 字符；本机暂存失败时请保持页面打开。已冻结的提交不能更换内容。`);
      setSubmitting(false);
    }
  }
  return <section ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={review ? '录音转写确认' : '录音'}
    className={`capture-sheet recording-workspace${review ? ' recording-workspace--review' : ''}`}>
    <button autoFocus type="button" className="sheet-close" onClick={close} disabled={submitting} aria-label="关闭录音">×</button>
    <div className="recording-viewport">
    <div className="recording-slide">
      <div className="recording-controls" aria-hidden={review} inert={review}>
        <div className="record-timer-row"><span className="timer">{String(minutes).padStart(2, '0')}:{String(seconds).padStart(2, '0')}</span></div>
        <div className="record-wave-row" aria-hidden="true"><div className="record-wave">{Array.from({ length: 45 }, (_, index) => <i key={index}
          style={{ height: `${recording ? 4 + Math.min(1, (view?.level ?? 0) * 8) * (24 + 64 * Math.abs(Math.sin(index * 1.8))) : 4}px`, animation: 'none' }} />)}</div></div>
        <div className="record-panel-foot">
          <button type="button" className="record-control" disabled={busy || retrying} aria-label={recording ? '暂停录音' : '继续录音'} onClick={() => recording ? void controller.current?.pause() : void controller.current?.resume()}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">{recording ? <path d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path d="m7 4 14 8-14 8z" />}</svg>
          </button>
          <button type="button" className="record-submit" aria-label="完成录音" disabled={busy || retrying} onClick={event => { event.currentTarget.blur(); void controller.current?.finish(); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2"><path d="m4 12 5 5L20 6" /></svg>
          </button>
        </div>
      </div>
      <div className="recording-transcript">
        <h2 className="central-transcript-head">录音转写确认</h2>
        {(issue || view?.issue) && <p className="recording-issue recording-issue--critical" role="alert">{issue || view?.issue}</p>}
        {!review && view?.recognitionIssue && <p className="recording-issue" role="status">{view.recognitionIssue}</p>}
        {view?.progress && <p className="recording-issue" role="status">{view.progress}</p>}
        {recording ? <div className="sheet-text sheet-text--typing recording-stream" ref={liveText} role="log" aria-live="off" aria-label="实时转写文字"
          onScroll={event => { const element = event.currentTarget; followText.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}>
          {view?.session.editorText}<span className="recording-interim">{view?.interim}</span>
          <span className="recording-live-caret" aria-hidden="true" />
          {!view?.session.editorText && !view?.interim && <span className="recording-placeholder">说出此刻的想法，识别文字会显示在这里…</span>}
        </div> : <textarea className="sheet-text sheet-text--typing" value={view?.session.editorText ?? ''} aria-label="录音文字" readOnly={busy || view?.session.submission !== 'unsubmitted'}
          onChange={event => { setIssue(''); controller.current?.edit(event.target.value); }} />
        }
        {!recording && !busy && <div className="recording-review-tools">
          <span>{view?.session.editorText.length ?? 0}/{MAX_INPUT_LENGTH}</span>
          {retrying ? <button type="button" onClick={() => controller.current?.cancelRetry()}>取消重试</button>
            : <button type="button" disabled={busy} onClick={() => void controller.current?.retry().catch(() => setIssue('缓存暂时无法读取，当前文字保留。'))}>重试缓存识别</button>}
          {!retrying && <button type="button" disabled={busy} onClick={() => void controller.current?.retry(true).catch(() => setIssue('缓存暂时无法读取，当前文字保留。'))}>重新识别全部</button>}
          {review && <button type="button" disabled={busy || retrying || (view?.session.capturedMs ?? 0) >= 600000} onClick={() => void controller.current?.resume()}>继续录音</button>}
        </div>}
        {!recording && !busy && view?.candidate !== null && view?.candidate !== undefined && <section className="recording-candidate" aria-label="新识别候选稿">
          <h3>新识别候选稿</h3><p>{view.candidate || '此次未返回文字，请保留当前稿。'}</p>
          <button type="button" disabled={!view.candidate} onClick={() => controller.current?.useCandidate()}>使用新稿</button>
          <button type="button" onClick={() => controller.current?.keepText()}>保留当前文字</button>
        </section>}
        <footer className="type-sheet-foot"><button type="button" className="organize" disabled={recording || busy || retrying || !view?.session.editorText.trim() || (view?.session.editorText.length ?? 0) > MAX_INPUT_LENGTH}
          onClick={() => void submit()}>开始整理吧</button></footer>
      </div>
    </div>
    </div>
      {confirmExit && <div className="recording-exit" role="alertdialog" aria-label="放弃录音确认">
        <h3>放弃这段录音和未提交文字？</h3><p>放弃会删除本次临时内容；继续编辑将保持暂停，不会自动打开麦克风。</p>
        <div className="note-delete-actions">
        <button type="button" onClick={() => setConfirmExit(false)}>继续编辑</button>
        <button type="button" className={view ? 'note-delete-confirm' : undefined} onClick={() => {
          if (!view) { onClose(); return; }
          void controller.current?.discard().then(onClose).catch(() => setIssue('清理失败，临时内容仍保留。'));
        }}>{view ? '放弃并退出' : '关闭并保留本机内容'}</button>
        </div>
      </div>}
  </section>;
}
