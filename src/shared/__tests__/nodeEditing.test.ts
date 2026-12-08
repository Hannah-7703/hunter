import { describe, expect, it } from 'vitest';
import { dropTheme, magnetizedPosition, moveContextNode, noteLocations, orderedContextNodes, parseNodeMove, themeFootprints } from '../nodeEditing';
import { parseThemeEdit } from '../themeEditing';
import type { MindNode, Theme } from '../domain';

const node = (id: string, themeId: string | null, x = 0): MindNode => ({ id, userId: 'user', noteId: 'note', sourceItemId: `point-${id}`, sourceType: 'note_key_point', label: '摘要', detail: '详情', themeId, canvasX: x, canvasY: 0, version: '1', listOrder: 1, createdAt: '2026-11-25T00:00:00Z', updatedAt: '2026-11-25T00:00:00Z' });
describe('desktop node editing contract', () => {
  it('preserves theme in the gap between snap and detach boundaries', () => {
    const current = node('a', 't');
    const footprints = [{ id: 't', x: 0, y: 0, radius: 100 }, { id: 'u', x: 1000, y: 0, radius: 100 }];
    expect(dropTheme(current, 250, 0, footprints)).toBe('t');
    expect(dropTheme(current, 400, 0, footprints)).toBeNull();
    expect(dropTheme(current, 980, 0, footprints)).toBe('u');
    expect(dropTheme(node('b', null), 500, 0, footprints)).toBeNull();
  });
  it('excludes the dragged node from a fixed original footprint', () => {
    const themes = [{ id: 't', canvasX: 0, canvasY: 0 }] as Theme[];
    const footprint = themeFootprints(themes, [node('a', 't', 500), node('b', 't', 10)], 'a')[0];
    expect(footprint.radius).toBeLessThan(200);
  });
  it('settles a cross-theme drop a short distance toward its target', () => {
    const footprints = [{ id: 'target', x: 100, y: 0, radius: 60 }];
    expect(magnetizedPosition(node('a', null), { themeId: 'target', canvasX: 40, canvasY: 0 }, footprints, 1)).toEqual({ themeId: 'target', canvasX: 50.8, canvasY: 0 });
    expect(magnetizedPosition(node('a', 'target'), { themeId: 'target', canvasX: 40, canvasY: 0 }, footprints, 1)).toEqual({ themeId: 'target', canvasX: 40, canvasY: 0 });
    expect(magnetizedPosition(node('a', 'target'), { themeId: null, canvasX: 40, canvasY: 0 }, footprints, 1)).toEqual({ themeId: null, canvasX: 40, canvasY: 0 });
    expect(magnetizedPosition(node('a', null), { themeId: 'target', canvasX: 0, canvasY: 0 }, [{ id: 'target', x: 1000, y: 0, radius: 60 }], .1).canvasX).toBeLessThan(100);
  });
  it('orders by source and merges only adjacent equal themes', () => {
    const nodes = [node('d', 't'), node('a', 't'), node('c', null), node('b', 't')];
    expect(noteLocations(['point-a', 'point-b', 'deleted', 'point-c', 'point-d'], nodes)).toEqual([
      { kind: 'theme', id: 't' }, { kind: 'node', id: 'c' }, { kind: 'theme', id: 't' },
    ]);
  });
  it('rejects unsafe coordinates, extra mutation fields and missing expectations', () => {
    const valid = { themeId: null, canvasX: 2, canvasY: 3, expected: { version: '1' } };
    expect(parseNodeMove(valid)).toEqual(valid);
    expect(() => parseNodeMove({ ...valid, canvasX: Infinity })).toThrow();
    expect(() => parseNodeMove({ ...valid, label: '不可改' })).toThrow();
    expect(() => parseNodeMove({ ...valid, expected: {} })).toThrow();
    expect(() => parseNodeMove({ ...valid, expected: { version: '1', canvasX: 0 } })).toThrow();
    expect(() => parseNodeMove({ ...valid, expected: { version: '9223372036854775808' } })).toThrow();
  });
  it('reorders only the detail list and leaves canvas coordinates untouched', () => {
    const first = { ...node('first', 'theme', 1), listOrder: 1 };
    const second = { ...node('second', 'theme', 2), listOrder: 2 };
    const scatter = node('scatter', null, 3);
    const ids = orderedContextNodes([second, scatter, first], 'theme').map(value => value.id);
    expect(ids).toEqual(['first', 'second']);
    expect(moveContextNode(ids, 'second', 'first')).toEqual(['second', 'first']);
    expect(moveContextNode(ids, 'first', 'second')).toEqual(['second', 'first']);
    expect([first.canvasX, second.canvasX, scatter.canvasX]).toEqual([1, 2, 3]);
    expect(orderedContextNodes([second, scatter, first], null).map(value => value.id)).toEqual(['scatter']);
  });
  it('enforces semantic length by Unicode characters and protects expected fields', () => {
    expect(parseThemeEdit({ semanticSummary: ` ${'😀'.repeat(2000)} `, expectedSemanticSummary: '旧摘要' }).semanticSummary).toHaveLength(4000);
    expect(() => parseThemeEdit({ semanticSummary: '😀'.repeat(2001), expectedSemanticSummary: '旧摘要' })).toThrow();
    expect(() => parseThemeEdit({ semanticSummary: '  ', expectedSemanticSummary: '' })).toThrow();
    expect(() => parseThemeEdit({ semanticSummary: '摘要' })).toThrow();
    expect(() => parseThemeEdit({ title: '标题', expectedTitle: '旧名', userId: 'other' })).toThrow();
  });
});
