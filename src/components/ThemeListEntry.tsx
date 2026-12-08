'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Theme } from '@/shared/domain';
import { parseThemeEdit, type SavedTheme, type ThemeEdit } from '@/shared/themeEditing';

export function ThemeListEntry({ theme, onPreview, onOpen, onSave }: {
  theme: Theme; onPreview: (active: boolean) => void; onOpen: () => void;
  onSave: (id: string, edit: ThemeEdit) => Promise<SavedTheme>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: theme.title, semanticSummary: theme.semanticSummary });
  const latest = useRef(draft);
  const baseline = useRef(draft);
  const [issue, setIssue] = useState('');
  const [revision, setRevision] = useState(0);
  const [composing, setComposing] = useState(false);
  const busy = useRef(false);
  const alive = useRef(true);
  const click = useRef<ReturnType<typeof setTimeout> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLTextAreaElement>(null);
  const saveRef = useRef<() => Promise<void>>(async () => {});
  const focused = useRef(false);
  const draftKey = `aha-v3:${theme.userId}:theme-edit:${theme.id}`;
  const persist = (value: typeof draft, expected: typeof draft) => {
    try {
      if (value.title === expected.title && value.semanticSummary === expected.semanticSummary) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify({ value, expected }));
    } catch { /* The current input remains in memory and can still save remotely. */ }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (click.current) clearTimeout(click.current); }; }, []);
  useEffect(() => {
    if (!editing) { const next = { title: theme.title, semanticSummary: theme.semanticSummary }; baseline.current = next; latest.current = next; setDraft(next); }
  }, [theme.title, theme.semanticSummary, editing]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const restored = JSON.parse(raw);
      if (!restored || !restored.value || !restored.expected || !['title', 'semanticSummary'].every(key =>
        typeof restored.value[key] === 'string' && typeof restored.expected[key] === 'string')) return;
      const current = { title: theme.title, semanticSummary: theme.semanticSummary };
      if (restored.value.title === current.title && restored.value.semanticSummary === current.semanticSummary) { localStorage.removeItem(draftKey); return; }
      latest.current = restored.value; baseline.current = restored.expected; setDraft(restored.value); setEditing(true);
      if (restored.expected.title !== current.title || restored.expected.semanticSummary !== current.semanticSummary) setIssue('远端主题已更新，本机编辑已保留，请核对后重试。');
    } catch { setIssue('本机编辑草稿无法读取，请保留浏览器数据。'); }
    // A keyed instance belongs to one theme and account; polling must not reload its buffer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  useLayoutEffect(() => { if (editing) titleInput.current?.focus({ preventScroll: true }); }, [editing]);
  useLayoutEffect(() => {
    root.current?.querySelectorAll('textarea').forEach(input => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; });
  }, [draft, editing]);
  saveRef.current = async () => {
    if (busy.current || composing) return;
    const sent = latest.current, old = baseline.current;
    const raw: ThemeEdit = {};
    if (sent.title !== old.title) { raw.title = sent.title; raw.expectedTitle = old.title; }
    if (sent.semanticSummary !== old.semanticSummary) { raw.semanticSummary = sent.semanticSummary; raw.expectedSemanticSummary = old.semanticSummary; }
    if (!Object.keys(raw).length) return;
    let edit;
    try { edit = parseThemeEdit(raw); } catch { setIssue('主题名须为 1–80 字符，语义摘要须为 1–2000 字符，不能只含空白；输入已保留。'); return; }
    busy.current = true;
    try {
      const saved = await onSave(theme.id, edit);
      baseline.current = { title: saved.title, semanticSummary: saved.semanticSummary };
      if (alive.current) {
        const next = { title: latest.current.title === sent.title ? saved.title : latest.current.title,
          semanticSummary: latest.current.semanticSummary === sent.semanticSummary ? saved.semanticSummary : latest.current.semanticSummary };
        latest.current = next; setDraft(next); setIssue('');
        persist(next, baseline.current);
        if (!focused.current && next.title === saved.title && next.semanticSummary === saved.semanticSummary) setEditing(false);
      }
    } catch { if (alive.current) setIssue('未保存，输入已保留。其他窗口可能已修改此主题，请核对后重试。'); }
    finally { busy.current = false; if (alive.current && latest.current !== sent) setRevision(value => value + 1); }
  };
  useEffect(() => {
    if (!editing || composing || issue) return;
    const timer = setTimeout(() => void saveRef.current(), 600);
    return () => clearTimeout(timer);
  }, [draft, editing, composing, issue, revision]);
  function change(field: 'title' | 'semanticSummary', value: string) {
    const next = { ...latest.current, [field]: field === 'title' ? value.replace(/[\r\n\u2028\u2029]+/g, ' ') : value };
    latest.current = next; setDraft(next); setIssue('');
    persist(next, baseline.current);
  }
  return <div ref={root} className={`theme-list-item${editing ? ' theme-list-item--editing' : ''}`}>
    {editing ? <div className="theme-entry theme-entry--editing" onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onFocus={() => { focused.current = true; }} onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focused.current = false;
        if (latest.current.title === baseline.current.title && latest.current.semanticSummary === baseline.current.semanticSummary) setEditing(false);
        else void saveRef.current();
      }}>
      <strong><textarea ref={titleInput} rows={1} className="note-field note-field--editing" aria-label="主题名称" maxLength={80} value={draft.title} onChange={event => change('title', event.target.value)} /></strong>
      <textarea rows={1} className="note-field note-field--editing" aria-label="主题语义摘要" value={draft.semanticSummary} onChange={event => change('semanticSummary', event.target.value)} />
      {issue && <><p className="note-task-status" role="alert">{issue}</p><button className="note-action" onClick={() => { setIssue(''); void saveRef.current(); }}>重试保存</button>
        <button className="note-action" onClick={() => {
          if (!window.confirm('载入最新内容会替换当前未保存编辑，是否继续？')) return;
          const next = { title: theme.title, semanticSummary: theme.semanticSummary };
          baseline.current = next; latest.current = next; setDraft(next); persist(next, next); setIssue(''); setEditing(false);
        }}>载入最新内容</button></>}
    </div> : <button type="button" className="theme-entry" onPointerEnter={() => onPreview(true)} onPointerLeave={() => onPreview(false)}
      onFocus={() => onPreview(true)} onBlur={() => onPreview(false)}
      onClick={event => {
        if (event.detail === 0) { onOpen(); return; }
        if (click.current) clearTimeout(click.current);
        click.current = setTimeout(onOpen, 500);
      }} onDoubleClick={() => {
        if (click.current) clearTimeout(click.current);
        onPreview(false); setEditing(true);
      }} onKeyDown={event => { if (event.key === 'F2') { event.preventDefault(); onPreview(false); setEditing(true); } }}>
      <strong>{theme.title}</strong><span>{theme.semanticSummary}</span>
    </button>}
  </div>;
}
