'use client';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkspaceNote } from '@/shared/workspace';
import { parseNoteEdit, parseNoteEditDraft, type EditableNoteFields } from '@/shared/noteEditing';
import { workspaceRequest, WorkspaceApiError } from '@/lib/workspaceClient';
import { NoteExport } from '@/components/NoteExport';

const fields = (note: WorkspaceNote): EditableNoteFields => ({ title: note.title, keyPoints: note.keyPoints,
  emotionInsight: note.emotionInsight?.present ? { summary: note.emotionInsight.summary, detail: note.emotionInsight.detail } : null });

function NoteField({ value, label, maxLength, editable, onChange }: {
  value: string; label: string; maxLength: number; editable: boolean; onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const showInput = editing && editable;

  useLayoutEffect(() => {
    if (showInput) input.current?.focus({ preventScroll: true });
  }, [showInput]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight + 2}px`;
  }, [value, showInput]);

  if (showInput) return <textarea
    ref={input}
    className="note-field note-field--editing"
    aria-label={label}
    value={value}
    rows={1}
    maxLength={maxLength}
    onChange={event => onChange(event.target.value)}
    onBlur={() => setEditing(false)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }}
  />;

  return editable
    ? <button ref={trigger} type="button" className="note-field note-field--trigger" aria-description={`编辑${label}`} onClick={() => setEditing(true)}>{value || `填写${label}`}</button>
    : <span className="note-field note-readonly">{value}</span>;
}

function NoteSection({ title, children }: { title: string; children: ReactNode }) {
  return <details className="note-section" open>
    <summary><h2>{title}</h2></summary>
    {children}
  </details>;
}

export function NoteEditor({ note, userId, invalid, onSaved, onPointHover, highlightedPointId }: { note: WorkspaceNote; userId: string; invalid: boolean; onSaved: () => void; onPointHover?: (id: string | null) => void; highlightedPointId?: string }) {
  const key = `aha-v3:${userId}:note-edit:${note.id}`;
  const [value, setValue] = useState(() => fields(note));
  const [message, setMessage] = useState('');
  const savedFields = useRef(fields(note));
  useEffect(() => {
    if (message !== '已保存') return;
    const timer = setTimeout(() => setMessage(current => current === '已保存' ? '' : current), 3000);
    return () => clearTimeout(timer);
  }, [message]);
  const [conflict, setConflict] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const version = useRef(note.contentVersion);
  const latest = useRef(value);
  const revision = useRef(0);
  const saving = useRef(false);
  const mounted = useRef(false);
  const [retry, setRetry] = useState(0);
  const savedCallback = useRef(onSaved);
  useEffect(() => { savedCallback.current = onSaved; }, [onSaved]);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const restored = parseNoteEditDraft(JSON.parse(raw));
        const { expectedVersion, ...edit } = restored;
        if (JSON.stringify(edit) === JSON.stringify(fields(note))) localStorage.removeItem(key);
        else {
          latest.current = edit; version.current = expectedVersion; revision.current++;
          dirtyRef.current = true;
          queueMicrotask(() => {
            if (!active) return;
            setValue(edit); setDirty(true);
            setMessage(expectedVersion === note.contentVersion ? '已恢复未保存编辑' : '远端内容已更新，本机编辑已保留');
            if (expectedVersion !== note.contentVersion) setConflict(true);
          });
        }
      }
    } catch {
      queueMicrotask(() => { if (active) setMessage('本机编辑草稿无法读取，请保留浏览器数据'); });
    }
    return () => { active = false; mounted.current = false; };
    // Each editor instance belongs to exactly one note and account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!dirtyRef.current && !saving.current && note.contentVersion >= version.current) { latest.current = fields(note); savedFields.current = latest.current; setValue(latest.current); version.current = note.contentVersion; }
  }, [note, dirty]);
  useEffect(() => {
    if (!dirty || !note.canEdit || conflict) return;
    const timer = setTimeout(async () => {
      if (saving.current) return;
      const sentRevision = revision.current;
      let input;
      try { input = parseNoteEdit({ ...latest.current, expectedVersion: version.current }); }
      catch { setMessage('标题、摘要和详情不能为空，或内容超出长度限制；编辑已保留'); return; }
      saving.current = true; setSaveFailed(false); setMessage('正在保存…');
      try {
        const result = await workspaceRequest<{ contentVersion: number }>(`/api/notes/${encodeURIComponent(note.id)}`, {
          method: 'PATCH', headers: { 'X-Workspace-User': userId }, body: JSON.stringify(input),
        });
        version.current = result.contentVersion;
        const { expectedVersion: _savedVersion, ...saved } = input;
        savedFields.current = saved;
        if (!mounted.current) return; // The persisted buffer is reconciled on reopening.
        if (revision.current === sentRevision) {
          const { expectedVersion: _version, ...normalized } = input;
          latest.current = normalized; setValue(normalized);
          try { localStorage.removeItem(key); } catch { /* The remote save remains authoritative. */ }
          dirtyRef.current = false; setDirty(false); setMessage('已保存');
        } else {
          try { localStorage.setItem(key, JSON.stringify({ ...latest.current, expectedVersion: version.current })); } catch { setMessage('本机暂存失败，请保持页面打开'); }
        }
        savedCallback.current();
      } catch (error) {
        if (!mounted.current) return;
        if (error instanceof WorkspaceApiError && error.status === 401) window.dispatchEvent(new Event('aha-session-invalid'));
        if (error instanceof WorkspaceApiError && error.code === 'EDIT_VERSION_CONFLICT') { setConflict(true); setMessage('远端内容已更新，本机编辑已保留，请载入最新内容后核对'); }
        else { setSaveFailed(true); setMessage('保存未完成，编辑已保留，可重试'); }
      } finally { saving.current = false; if (mounted.current && revision.current !== sentRevision) setRetry(count => count + 1); }
    }, 600);
    return () => clearTimeout(timer);
  }, [dirty, value, note.id, note.canEdit, userId, key, conflict, retry]);
  function change(next: EditableNoteFields) {
    latest.current = next; revision.current++; dirtyRef.current = true; setValue(next); setDirty(true); setSaveFailed(false); setMessage('尚未保存');
    try { localStorage.setItem(key, JSON.stringify({ ...next, expectedVersion: version.current })); }
    catch { setMessage('本机暂存失败，请保持页面打开'); }
  }
  async function reload() {
    if (!window.confirm('载入最新内容会替换当前未保存编辑，是否继续？')) return;
    try {
      const fresh = await workspaceRequest<WorkspaceNote>(`/api/notes/${encodeURIComponent(note.id)}`, { headers: { 'X-Workspace-User': userId } });
      if (!mounted.current) return;
      localStorage.removeItem(key); latest.current = fields(fresh); version.current = fresh.contentVersion;
      savedFields.current = latest.current;
      dirtyRef.current = false; setValue(latest.current); setDirty(false); setConflict(false); setSaveFailed(false); setMessage('已载入最新内容'); savedCallback.current();
    } catch (error) {
      if (error instanceof WorkspaceApiError && error.status === 401) window.dispatchEvent(new Event('aha-session-invalid'));
      if (mounted.current) setMessage('读取失败，当前编辑已保留');
    }
  }
  const emotion = value.emotionInsight;
  return <>
    <div className="note-title-row">
      <h1 className="note-title"><NoteField label="标题" value={value.title} maxLength={80} editable={note.canEdit}
        onChange={title => change({ ...value, title: title.replace(/\r?\n/g, ' ') })} /></h1>
      <NoteExport available={note.cleanedOriginal !== null || invalid} getContent={() => ({ ...savedFields.current, cleanedOriginal: note.cleanedOriginal })} />
    </div>
    <div className="note-save-state" role="status">{message || (invalid ? '原始输入已保存，本次未生成节点。' : !note.canEdit ? '节点创建完成后可编辑' : '')}</div>
    {saveFailed && <button className="note-action note-retry" type="button" aria-label="重试保存" title="重试保存" onClick={() => setRetry(count => count + 1)}>↻</button>}
    {conflict && <button className="note-action" type="button" onClick={() => void reload()}>载入最新内容</button>}
    <NoteSection title="提炼原文">
      <p className="note-glass-card note-original note-readonly">{note.cleanedOriginal ?? (invalid ? '未提炼出有效内容' : '整理文本尚未生成')}</p>
    </NoteSection>
    <NoteSection title="看见自己">
      <div className="note-insights">
        {emotion && <article className="note-glass-card" aria-label="情绪洞察">
          <div className="note-summary"><NoteField label="情绪洞察摘要" value={emotion.summary} maxLength={120} editable={note.canEdit}
            onChange={summary => change({ ...value, emotionInsight: { ...emotion, summary } })} /></div>
          <div className="note-detail"><NoteField label="情绪洞察详情" value={emotion.detail} maxLength={4000} editable={note.canEdit}
            onChange={detail => change({ ...value, emotionInsight: { ...emotion, detail } })} /></div>
        </article>}
        {value.keyPoints.map((point, index) => <article className={`note-glass-card${point.id === highlightedPointId ? ' note-glass-card--search-match' : ''}`} data-source-item-id={point.id} key={point.id} tabIndex={0}
          onPointerEnter={event => { if (event.pointerType === 'mouse') onPointHover?.(point.id); }} onPointerLeave={() => onPointHover?.(null)}
          onFocus={event => { if (event.target === event.currentTarget) onPointHover?.(point.id); else onPointHover?.(null); }}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) onPointHover?.(null); }}>
          <div className="note-summary"><NoteField label={`第 ${index + 1} 条核心要点摘要`} value={point.summary} maxLength={120} editable={note.canEdit}
            onChange={summary => change({ ...value, keyPoints: value.keyPoints.map(item => item.id === point.id ? { ...item, summary } : item) })} /></div>
          <div className="note-detail"><NoteField label={`第 ${index + 1} 条核心要点详情`} value={point.detail} maxLength={4000} editable={note.canEdit}
            onChange={detail => change({ ...value, keyPoints: value.keyPoints.map(item => item.id === point.id ? { ...item, detail } : item) })} /></div>
        </article>)}
      </div>
    </NoteSection>
  </>;
}
