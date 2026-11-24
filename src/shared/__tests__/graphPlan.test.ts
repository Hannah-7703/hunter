import { describe, expect, it } from 'vitest';
import { buildGraphPlan, retainValidClusterGroups } from '@/shared/graphPlan';
import { newCandidates, type GraphSnapshot } from '@/shared/graphAnalysis';
import { phase1FixtureMindNodes, phase1FixtureThemes } from '@/shared/fixtures/phase1';
import { NODE_GAP, THEME_GAP, nodeRadius } from '@/shared/canvasPacking';
const snapshot: GraphSnapshot = { operationId: 'op', noteId: 'note', themes: [], nodes: [], keyPoints: [
  { id: 'a', summary: '事实', detail: '事实详情' }, { id: 'b', summary: '计划', detail: '计划详情' },
] };
describe('graph placement plans', () => {
  it('creates related two-point groups with stable theme identities and safe positions', () => {
    const cluster = { groups: [{ title: '主题', semanticSummary: '语义', candidateIds: ['a', 'b'] }], ungroupedIds: [] };
    const first = buildGraphPlan(snapshot, 'initial', [], cluster, 'stable');
    expect(first).toEqual(buildGraphPlan(snapshot, 'initial', [], cluster, 'stable'));
    expect(first.themes).toHaveLength(1);
    expect(first.nodes.every(node => node.themeId === first.themes[0].id)).toBe(true);
    const [a,b] = first.nodes;
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(nodeRadius(a.id,true) + nodeRadius(b.id,true) + NODE_GAP - 1e-6);
  });
  it('separates packed themes using the real member extents', () => {
    const input = { ...snapshot, keyPoints: [...snapshot.keyPoints, { id:'c', summary:'c', detail:'c' }, { id:'d', summary:'d', detail:'d' }] };
    const groups = [['a','b'],['c','d']].map((candidateIds,index) => ({ title:`主题${index}`, semanticSummary:'语义', candidateIds }));
    const plan = buildGraphPlan(input,'initial',[],{ groups,ungroupedIds:[] },'stable');
    expect(plan.themes).toHaveLength(2);
    for (const a of plan.nodes) for (const b of plan.nodes) {
      if (a.themeId === b.themeId) continue;
      expect(Math.hypot(a.x-b.x,a.y-b.y)-nodeRadius(a.id,true)-nodeRadius(b.id,true)).toBeGreaterThanOrEqual(THEME_GAP-1e-6);
    }
  });
  it('retains existing nodes while placing newly matched points', () => {
    const input = { ...snapshot, themes: phase1FixtureThemes, nodes: phase1FixtureMindNodes };
    const original = JSON.stringify(input);
    const plan = buildGraphPlan(input, 'initial', [{ pointId: 'a', themeId: input.themes[0].id }, { pointId: 'b', themeId: null }], null, 'stable');
    expect(plan.nodes).toHaveLength(2); expect(plan.themes).toEqual([]);
    expect(JSON.stringify(input)).toBe(original);
  });
  it('moves neighboring themes as a whole when a matched theme grows', () => {
    const [first, second] = phase1FixtureThemes;
    const themes = [{ ...first, canvasX: 0, canvasY: 0 }, { ...second, canvasX: 500, canvasY: 0 }];
    const existing = [
      { ...phase1FixtureMindNodes[0], themeId: first.id, canvasX: -120, canvasY: 0 },
      { ...phase1FixtureMindNodes[1], themeId: first.id, canvasX: 120, canvasY: 0 },
      { ...phase1FixtureMindNodes[2], themeId: second.id, canvasX: 380, canvasY: 0 },
      { ...phase1FixtureMindNodes[3], themeId: second.id, canvasX: 620, canvasY: 0 },
    ];
    const plan = buildGraphPlan({ ...snapshot, keyPoints: [snapshot.keyPoints[0]], themes, nodes: existing }, 'initial',
      [{ pointId: 'a', themeId: first.id }], null, 'grow');
    expect(plan.relocations.some(item => item.id === second.id)).toBe(true);
    const moved = plan.relocations.find(item => item.id === second.id)!;
    const originalOffset = existing[2].canvasX - second.canvasX;
    expect(moved.x + originalOffset - plan.nodes[0].x).not.toBe(0);
    expect(plan.nodes[0].themeId).toBe(first.id);
  });
  it('drops invalidated singleton groups without moving the remaining old scatter', () => {
    const captured = newCandidates(snapshot);
    const cluster = { groups: [{ title: '主题', semanticSummary: '语义', candidateIds: ['a', 'b'] }], ungroupedIds: [] };
    expect(retainValidClusterGroups(cluster, captured, [captured[0]])).toEqual({ groups: [], ungroupedIds: ['a'] });
    const changed = [{ ...captured[0], detail: '用户修改后的详情' }, captured[1]];
    expect(retainValidClusterGroups(cluster, captured, changed).groups).toEqual([]);
  });
});
