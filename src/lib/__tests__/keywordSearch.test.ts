import { describe, expect, it } from 'vitest';
import type { MindNode } from '@/shared/domain';
import { searchNodes } from '@/lib/keywordSearch';

function node(id: string, label: string, detail: string, themeId: string | null = null): MindNode {
  return { id, label, detail, themeId, userId: 'owner', noteId: `note-${id}`, sourceItemId: id,
    sourceType: 'note_key_point', canvasX: 0, canvasY: 0, version: '1', listOrder: 1,
    createdAt: '2026-12-21T00:00:00Z', updatedAt: '2026-12-21T00:00:00Z' };
}

describe('local node keyword search', () => {
  it('finds summary and detail matches across themes and scattered nodes, without changing their order', () => {
    const nodes = [node('a', '产品价值', '宣传时突出收益', 'theme-a'), node('b', '宣传选题', '用户问题', 'theme-b'), node('c', '新想法', '宣传开头'), node('d', '推广文案', '强调价值')];
    expect(searchNodes(nodes, '宣传').map(item => item.id)).toEqual(['b', 'a', 'c']);
    expect(nodes.map(item => item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(nodes.every(item => item.listOrder === 1)).toBe(true);
  });
  it('ignores case, outer spaces and full-width variants, and treats punctuation literally', () => {
    const nodes = [node('a', 'ＡＩ 产品', '使用 [draft].* 作为标记')];
    expect(searchNodes(nodes, ' ai ')).toEqual(nodes);
    expect(searchNodes(nodes, '[draft].*')).toEqual(nodes);
    expect(searchNodes(nodes, '.*内容')).toEqual([]);
  });
  it('does not return every node for an empty query or infer synonyms', () => {
    const nodes = [node('a', '推广文案', '说明产品收益')];
    expect(searchNodes(nodes, '  ')).toEqual([]);
    expect(searchNodes(nodes, '宣传')).toEqual([]);
  });
  it('uses a stable order for equally ranked hits', () => {
    const old = node('a', '宣传', '旧记录');
    const recent = { ...node('c', '宣传', '新记录'), createdAt: '2026-12-22T00:00:00Z' };
    expect(searchNodes([recent, old, node('b', '宣传', '同日记录')], '宣传').map(item => item.id)).toEqual(['c', 'a', 'b']);
  });
});
