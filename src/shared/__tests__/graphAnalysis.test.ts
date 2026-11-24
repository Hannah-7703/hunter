import { describe, expect, it } from 'vitest';
import { parseClusters, parseThemeMatches, shouldCluster, type GraphCandidate } from '@/shared/graphAnalysis';
import { phase1FixtureThemes } from '@/shared/fixtures/phase1';
const candidates: GraphCandidate[] = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, nodeId: id, noteId: 'note', summary: id, detail: id, isNew: true }));
const group = (ids: string[]) => ({ title: '主题', semanticSummary: '共同语义', candidateIds: ids });
describe('graph output authorization boundary', () => {
  it('supports multiple groups and explicit remaining scatters', () => {
    expect(parseClusters({ groups: [group(['a', 'b']), group(['c', 'd'])], ungroupedIds: ['e'] }, candidates).groups).toHaveLength(2);
  });
  it.each([
    { groups: [group(['a'])], ungroupedIds: ['b', 'c', 'd', 'e'] },
    { groups: [group(['a', 'b']), group(['b', 'c'])], ungroupedIds: ['d', 'e'] },
    { groups: [group(['a', 'foreign'])], ungroupedIds: ['b', 'c', 'd', 'e'] },
    { groups: [], ungroupedIds: ['a'] },
    { groups: [{ ...group(['a', 'b']), colorKey: 'sprout' }], ungroupedIds: ['c', 'd', 'e'] },
  ])('rejects singletons, duplicates, unauthorized IDs, omissions and model colors', value => {
    expect(() => parseClusters(value, candidates)).toThrow('GRAPH_INVALID_RESPONSE');
  });
  it('accepts semantic no-group without treating it as a technical failure', () => {
    expect(parseClusters({ groups: [], ungroupedIds: candidates.map(item => item.id) }, candidates).groups).toEqual([]);
  });
  it('rejects unknown themes and missing or duplicate point assignments', () => {
    const points = [{ id: 'a', summary: '观点', detail: '详情' }];
    expect(() => parseThemeMatches({ matches: [{ pointId: 'a', themeId: 'foreign' }] }, points, phase1FixtureThemes)).toThrow();
    expect(() => parseThemeMatches({ matches: [] }, points, phase1FixtureThemes)).toThrow();
    expect(parseThemeMatches({ matches: [{ pointId: 'a', themeId: null }] }, points, phase1FixtureThemes)).toEqual([{ pointId: 'a', themeId: null }]);
  });
  it('follows confirmed trigger boundaries without a three-new-scatter counter', () => {
    expect(shouldCluster(false, 1, 1)).toBe(true);
    expect(shouldCluster(true, 1, 4)).toBe(false);
    expect(shouldCluster(true, 1, 5)).toBe(true);
    expect(shouldCluster(true, 0, 6)).toBe(false);
    expect(shouldCluster(true, 1, 7)).toBe(true);
  });
});
