import type { EditableNoteFields } from '@/shared/noteEditing';

type ExportContent = EditableNoteFields & { cleanedOriginal: string | null };
const escapeText = (text: string) => text.replace(/([\\`*_{}\[\]()#+\-.!>|])/g, '\\$1');
const lines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').map(escapeText).join('\n');

export function noteMarkdown(note: ExportContent): string {
  const sections = [`# ${escapeText(note.title.replace(/\r?\n/g, ' '))}`, `## 提炼原文\n\n${lines(note.cleanedOriginal ?? '未提炼出有效内容')}`];
  const points = note.keyPoints.map(point => `- ${lines(point.summary).replace(/\n/g, '\n  ')}\n\n  ${lines(point.detail).replace(/\n/g, '\n  ')}`);
  sections.push(`## 核心要点\n\n${points.join('\n\n') || '暂无核心要点'}`);
  if (note.emotionInsight) sections.push(`## 情绪洞察\n\n${lines(note.emotionInsight.summary)}\n\n${lines(note.emotionInsight.detail)}`);
  return sections.join('\n\n') + '\n';
}

export function noteFilename(title: string): string {
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[.\s]+$/g, '').slice(0, 100);
  return `${name || '笔记'}.md`;
}

export function themeMarkdown(title: string, nodes: readonly { label: string; detail: string; source?: string }[], emptyText: string): string {
  return [`# ${escapeText(title)}`, ...nodes.map(node => `## ${lines(node.label)}\n\n${lines(node.detail)}${node.source ? `\n\n${lines(node.source)}` : ''}`),
    ...(nodes.length ? [] : [lines(emptyText)])].join('\n\n') + '\n';
}
