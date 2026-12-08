'use client';
import { useEffect, useRef, useState } from 'react';
import { noteFilename, noteMarkdown } from '@/lib/noteExport';

type ExportProps = { available: boolean } & ({ getContent: () => Parameters<typeof noteMarkdown>[0]; getMarkdown?: never; title?: never }
  | { getContent?: never; getMarkdown: () => string; title: string });
export function NoteExport({ getContent, getMarkdown, title, available }: ExportProps) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target) && menu.current) menu.current.open = false; };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  useEffect(() => {
    if (!feedback || feedback.includes('失败')) return;
    const timer = window.setTimeout(() => setFeedback(''), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function exportNote(copy: boolean) {
    try {
      const content = getContent?.();
      const markdown = getMarkdown ? getMarkdown() : noteMarkdown(content!);
      if (copy) await navigator.clipboard.writeText(markdown);
      else {
        const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
        const anchor = document.createElement('a');
        anchor.href = url; anchor.download = noteFilename(title ?? content!.title);
        document.body.append(anchor); anchor.click(); anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setFeedback(copy ? '已复制全部内容' : '已导出 Markdown');
      if (menu.current) menu.current.open = false;
      trigger.current?.focus({ preventScroll: true });
    } catch { setFeedback(copy ? '复制失败，请重试' : '导出失败，请重试'); }
  }

  return <div className="note-export">
    <details ref={menu} onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); event.preventDefault();
      if (menu.current) menu.current.open = false;
      trigger.current?.focus({ preventScroll: true });
    }}>
      <summary ref={trigger} aria-label={getMarkdown ? '导出主题' : '导出笔记'} title={getMarkdown ? '导出主题' : '导出笔记'}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></svg>
      </summary>
      <div className="note-export-options">
        <button type="button" disabled={!available} onClick={() => void exportNote(false)}>导出 Markdown 文件</button>
        <button type="button" disabled={!available} onClick={() => void exportNote(true)}>复制全部</button>
      </div>
    </details>
    {feedback && <span className="note-export-feedback" role="status">{feedback}</span>}
  </div>;
}
