import { describe, expect, it } from 'vitest';
import { noteFilename, noteMarkdown, themeMarkdown } from '@/lib/noteExport';

describe('note Markdown export', () => {
  it('exports all saved content in order and preserves multiline details', () => {
    const markdown = noteMarkdown({ title: '笔记', cleanedOriginal: '整理后的原文',
      keyPoints: [{ id: 'point', summary: '要点', detail: '第一行\n第二行' }],
      emotionInsight: { summary: '情绪摘要', detail: '情绪详情' } });
    expect(markdown).toBe('# 笔记\n\n## 提炼原文\n\n整理后的原文\n\n## 核心要点\n\n- 要点\n\n  第一行\n  第二行\n\n## 情绪洞察\n\n情绪摘要\n\n情绪详情\n');
  });
  it('keeps user Markdown markers as text and generates a usable filename', () => {
    const markdown = noteMarkdown({ title: '#标题', cleanedOriginal: '[链接](地址)', keyPoints: [], emotionInsight: null });
    expect(markdown).toContain('# \\#标题');
    expect(markdown).toContain('\\[链接\\]\\(地址\\)');
    expect(markdown).not.toContain('## 情绪洞察');
    expect(noteFilename('标题/副标题?')).toBe('标题_副标题_.md');
    expect(noteFilename('')).toBe('笔记.md');
  });
  it('exports exactly the displayed theme content in its current order', () => {
    expect(themeMarkdown('主题', [{ label: '要点一', detail: '第一行\n第二行', source: '来源' }, { label: '*要点二*', detail: '详情' }], '暂无节点'))
      .toBe('# 主题\n\n## 要点一\n\n第一行\n第二行\n\n来源\n\n## \\*要点二\\*\n\n详情\n');
    expect(themeMarkdown('尚未归类', [], '暂无未归类节点')).toBe('# 尚未归类\n\n暂无未归类节点\n');
  });
});
