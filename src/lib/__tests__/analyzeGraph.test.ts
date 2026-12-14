import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ chat: vi.fn(), log: vi.fn() }));
vi.mock('@/lib/deepseekClient', () => ({ deepseekChat: mocks.chat }));
vi.mock('@/lib/logger', () => ({ logError: mocks.log }));
import { clusterScatters, matchThemes } from '@/lib/analyzeGraph';
import { phase1FixtureThemes } from '@/shared/fixtures/phase1';
import { parseClusters, parseThemeMatches } from '@/shared/graphAnalysis';
const point = { id: 'one', summary: '要点', detail: '详情' };
const candidate = { ...point, noteId: 'note', nodeId: 'node', isNew: true };
describe('graph model request boundaries', () => {
  beforeEach(() => vi.resetAllMocks());
  it('skips model matching when no themes exist and does not force a singleton theme', async () => {
    expect(await matchThemes([point], [])).toEqual([{ pointId: 'one', themeId: null }]);
    expect(await clusterScatters([candidate])).toEqual({ groups: [], ungroupedIds: ['one'] });
    expect(mocks.chat).not.toHaveBeenCalled();
  });
  it('does not turn transport failure into semantic no-match or retry locally', async () => {
    mocks.chat.mockResolvedValue({ error: { code: 'AI_TIMEOUT' } });
    await expect(matchThemes([point], phase1FixtureThemes)).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });
  it('rejects a model-provided foreign theme id before layout or persistence', async () => {
    mocks.chat.mockResolvedValue({ content: JSON.stringify({ matches: [{ pointId: 'one', themeId: 'foreign' }] }) });
    await expect(matchThemes([point], phase1FixtureThemes)).rejects.toThrow('GRAPH_INVALID_RESPONSE');
  });
  it('accepts no-group analysis and passes note provenance without exposing category labels', async () => {
    mocks.chat.mockResolvedValue({ content: JSON.stringify({ groups: [], ungroupedIds: ['one', 'two'] }) });
    expect((await clusterScatters([candidate, { ...candidate, id: 'two' }])).groups).toEqual([]);
    const messages = mocks.chat.mock.calls[0][0];
    const payload = JSON.parse(messages.at(-1).content);
    expect(messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
    const exampleInputs = [1, 3, 5].map(index => JSON.parse(messages[index].content).candidates);
    for (let index = 0; index < exampleInputs.length; index++) {
      expect(() => parseClusters(JSON.parse(messages[index * 2 + 2].content), exampleInputs[index])).not.toThrow();
    }
    const mixedExample = JSON.parse(messages[6].content);
    expect(mixedExample.groups).toHaveLength(2);
    expect(mixedExample.ungroupedIds).toEqual(['example-3-e']);
    expect(mixedExample.groups.flatMap((group: { candidateIds: string[] }) => group.candidateIds)).not.toContain('example-3-e');
    expect(Object.keys(payload.candidates[0])).toEqual(['id', 'noteId', 'summary', 'detail']);
    expect(payload.candidates[0].noteId).toBe('note');
    expect(mocks.chat.mock.calls[0][0][0].content).toMatch(/JSON/);
  });
  it('sends recognized types to both graph calls while allowing historical points without types', async () => {
    const typed = { ...candidate, type: '工作总结/复盘' as const };
    mocks.chat.mockResolvedValueOnce({ content: JSON.stringify({ matches: [{ pointId: 'one', themeId: null }] }) })
      .mockResolvedValueOnce({ content: JSON.stringify({ groups: [], ungroupedIds: ['one', 'two'] }) });
    await matchThemes([typed], phase1FixtureThemes);
    await clusterScatters([typed, { ...candidate, id: 'two' }]);
    expect(JSON.parse(mocks.chat.mock.calls[0][0].at(-1).content).points[0].type).toBe(typed.type);
    const matchingMessages = mocks.chat.mock.calls[0][0];
    for (const index of [1, 3, 5]) {
      const input = JSON.parse(matchingMessages[index].content);
      expect(() => parseThemeMatches(JSON.parse(matchingMessages[index + 1].content), input.points, input.themes)).not.toThrow();
    }
    expect(JSON.parse(matchingMessages[6].content).matches.map((match: { themeId: string | null }) => match.themeId)).toEqual(['example-theme-3-1', 'example-theme-3-1', null, null, null]);
    const { candidates } = JSON.parse(mocks.chat.mock.calls[1][0].at(-1).content);
    expect(candidates[0].type).toBe(typed.type);
    expect(candidates[1]).not.toHaveProperty('type');
  });
  it('retains retry feedback and recovers singleton output without another model request', async () => {
    const candidates = [candidate, { ...candidate, id: 'two' }];
    mocks.chat.mockResolvedValueOnce({ content: JSON.stringify({
      groups: [{ title: '单节点主题', semanticSummary: '不合法', candidateIds: ['one'] }], ungroupedIds: ['two'],
    }) }).mockResolvedValue({ content: JSON.stringify({ groups: [], ungroupedIds: ['one', 'two'] }) });
    await expect(clusterScatters(candidates, 'GRAPH_CLUSTER_VALIDATION:group_too_small')).resolves.toEqual({ groups: [], ungroupedIds: ['two', 'one'] });
    await clusterScatters(candidates, 'GRAPH_CLUSTER_VALIDATION:duplicate_candidate_id');
    await clusterScatters(candidates, 'GRAPH_INVALID_RESPONSE');
    await clusterScatters(candidates);
    expect(mocks.chat).toHaveBeenCalledTimes(4);
    const [small, duplicate, legacy, first] = mocks.chat.mock.calls.map(([messages]) => messages);
    expect(small[0].content).toContain('找不到合适同伴的放入 ungroupedIds，不要凑数');
    expect(duplicate[0].content).toContain('上一轮有候选 ID 重复出现');
    expect(duplicate[0].content).not.toContain('上一轮有分组不足两个节点');
    expect(legacy[0].content).toBe(first[0].content);
    expect(first[0].content).not.toContain('【本轮纠错】');
    expect(small.at(-1).content).toBe(first.at(-1).content);
  });
  it('records only safe upstream status metadata and preserves it for diagnosis', async () => {
    mocks.chat.mockResolvedValue({ error: { code: 'AI_UPSTREAM_HTTP', upstreamStatus: 429 } });
    await expect(matchThemes([point], phase1FixtureThemes)).rejects.toMatchObject({ code: 'AI_UPSTREAM_HTTP', upstreamStatus: 429 });
    expect(mocks.log).toHaveBeenCalledWith('GRAPH_AI_REQUEST_FAILED', expect.objectContaining({
      failureCode: 'AI_UPSTREAM_HTTP', upstreamStatus: 429, attemptCount: 1, durationMs: expect.any(Number),
    }));
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain(point.summary);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('semanticSummary');
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });
});
