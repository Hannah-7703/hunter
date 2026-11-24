'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Theme } from '@/shared/domain';
import { MAX_THEME_TITLE_LENGTH, normalizeThemeTitle } from '@/shared/themeTitle';
import { WorkspaceApiError } from '@/lib/workspaceClient';

type TitleDraft = { title: string; expectedTitle: string };
const saveDelayMs = 600;

export function ThemeTitleEditor({ theme, onRename }: {
  theme: Theme;
  onRename: (id: string, title: string, expectedTitle: string) => Promise<void>;
}) {
  const [edit, setEdit] = useState<TitleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const [composing, setComposing] = useState(false);
  const draft = useRef<TitleDraft | null>(null);
  const submitting = useRef(false);
  const focused = useRef(false);
  const restoreFocus = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const editing = edit !== null;

  useLayoutEffect(() => {
    if (editing && input.current) {
      const field = input.current;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    }
    else if (restoreFocus.current) { restoreFocus.current = false; trigger.current?.focus({ preventScroll: true }); }
  }, [editing]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight + 2}px`;
  }, [edit?.title]);

  const updateDraft = useCallback((value: TitleDraft | null) => { draft.current = value; setEdit(value); }, []);

  const save = useCallback(async function commitTitle() {
    const current = draft.current;
    if (!current || submitting.current) return;
    const title = normalizeThemeTitle(current.title);
    if (!title) { setIssue(`请输入 1–${MAX_THEME_TITLE_LENGTH} 个字符的主题名。`); return; }
    if (title === current.expectedTitle) {
      if (!focused.current) updateDraft(null);
      return;
    }
    submitting.current = true;
    setSaving(true);
    setIssue('');
    let saved = false;
    try {
      await onRename(theme.id, title, current.expectedTitle);
      saved = true;
      const latest = draft.current;
      if (latest) {
        const next = { title: latest === current ? title : latest.title, expectedTitle: title };
        updateDraft(!focused.current && normalizeThemeTitle(next.title) === title ? null : next);
      }
    }
    catch (failure) {
      if (failure instanceof WorkspaceApiError && failure.status === 409) setIssue('主题名已在别处更新。可复制当前输入，按 Esc 退出后重新编辑。');
      else if (failure instanceof WorkspaceApiError && failure.status === 404) setIssue('该主题已不存在。');
      else setIssue('主题名未保存，输入已保留。可按回车重试。');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
    // If another edit was made during a save, flush it when focus already left the field.
    if (saved && !focused.current && draft.current) void commitTitle();
  }, [onRename, theme.id, updateDraft]);

  useEffect(() => {
    if (!edit || saving || composing || issue || edit.title === edit.expectedTitle) return;
    const timer = window.setTimeout(() => void save(), saveDelayMs);
    return () => window.clearTimeout(timer);
  }, [edit, saving, composing, issue, save]);

  return edit ? <div className="theme-title-edit">
    <h1 className="context-title">
      <textarea ref={input} className="note-field note-field--editing" aria-label="主题名称" aria-describedby={issue ? 'theme-title-edit-issue' : undefined}
        rows={1} maxLength={MAX_THEME_TITLE_LENGTH} value={edit.title}
        onFocus={() => { focused.current = true; }}
        onBlur={() => { focused.current = false; if (!composing && !issue) void save(); }}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onChange={event => {
          if (!draft.current) return;
          updateDraft({ ...draft.current, title: event.target.value.replace(/[\r\n\u2028\u2029]+/g, ' ') });
          setIssue('');
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (!submitting.current) {
              focused.current = false; restoreFocus.current = true; updateDraft(null); setIssue('');
            }
          } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            void save();
          }
        }} />
    </h1>
    {issue && <p id="theme-title-edit-issue" className="note-task-status" role="alert">{issue}</p>}
  </div> : <h1 className="context-title"><button ref={trigger} className="note-field note-field--trigger" type="button" aria-description="编辑主题名称"
    onClick={() => updateDraft({ title: theme.title, expectedTitle: theme.title })}>{theme.title}</button></h1>;
}
