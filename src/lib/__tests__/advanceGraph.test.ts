import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ claim: vi.fn(), cache: vi.fn(), commit: vi.fn(), fail: vi.fn(), cleanup: vi.fn(), refresh: vi.fn(), read: vi.fn(), match: vi.fn(), cluster: vi.fn() }));
vi.mock('@/lib/noteOperations', async original => ({ ...await original<typeof import('@/lib/noteOperations')>(), readNoteOperation: mocks.read }));
vi.mock('@/lib/graphOperations', async original => ({ ...await original<typeof import('@/lib/graphOperations')>(),
  claimGraph: mocks.claim, cacheGraph: mocks.cache, commitGraph: mocks.commit, failGraph: mocks.fail, cleanupGraph: mocks.cleanup,
  refreshGraphSnapshot: mocks.refresh }));
vi.mock('@/lib/analyzeGraph', async original => ({ ...await original<typeof import('@/lib/analyzeGraph')>(), matchThemes: mocks.match, clusterScatters: mocks.cluster }));
import { advanceGraph } from '@/lib/advanceGraph';
import { GraphAnalysisError } from '@/lib/analyzeGraph';
import { parseClusters } from '@/shared/graphAnalysis';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const rawSnapshot = { operationId, noteId: 'note', keyPoints: [{ id: 'a', summary: '要点', detail: '详情' }], themes: [], nodes: [] };
const lease = { claimed: true, leaseToken: 'lease', version: 1, graphVersion: 0, phase: 'initial', snapshot: rawSnapshot,
  cachedMatches: null, cachedPlan: null, attempt: { id: 'attempt', captured: { phase: 'initial', snapshot: rawSnapshot }, result: null, previousErrorCode: null } };
describe('graph analysis and commit recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks(); mocks.claim.mockResolvedValue(lease); mocks.cache.mockResolvedValue(true); mocks.commit.mockResolvedValue('COMMITTED');
    mocks.refresh.mockResolvedValue(rawSnapshot);
    mocks.match.mockResolvedValue([{ pointId: 'a', themeId: null }]); mocks.cluster.mockResolvedValue({ groups: [], ungroupedIds: ['a'] });
    mocks.read.mockResolvedValue({ stage: 'completed' }); mocks.cleanup.mockResolvedValue(undefined); mocks.fail.mockResolvedValue(undefined);
  });
  it('does not analyze an unknown or unclaimed operation', async () => {
    mocks.claim.mockResolvedValue(null); expect(await advanceGraph('user', operationId)).toBeNull();
    mocks.claim.mockResolvedValue({ claimed: false }); await advanceGraph('user', operationId);
    expect(mocks.match).not.toHaveBeenCalled(); expect(mocks.cluster).not.toHaveBeenCalled();
  });
  it('persists semantic results and layout before committing nodes, and cleans only after commit', async () => {
    await advanceGraph('user', operationId);
    expect(mocks.cache.mock.calls.map(call => call[3])).toEqual(['matches', 'cluster', 'plan']);
    expect(mocks.cache.mock.invocationCallOrder.at(-1)).toBeLessThan(mocks.commit.mock.invocationCallOrder[0]);
    expect(mocks.commit.mock.invocationCallOrder[0]).toBeLessThan(mocks.cleanup.mock.invocationCallOrder[0]);
  });
  it('reuses a persisted plan without making any model request', async () => {
    mocks.claim.mockResolvedValue({ ...lease, cachedPlan: { nodes: [], themes: [], hasCluster: true } });
    await advanceGraph('user', operationId);
    expect(mocks.match).not.toHaveBeenCalled(); expect(mocks.cluster).not.toHaveBeenCalled(); expect(mocks.commit).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])('commits recovered singleton output alongside valid themes (all singleton: %s)', async allSingleton => {
    const snapshot = { ...rawSnapshot, keyPoints: ['a', 'b', 'c'].map(id => ({ id, summary: id, detail: id })) };
    mocks.claim.mockResolvedValue({ ...lease, snapshot, attempt: { ...lease.attempt, captured: { phase: 'initial', snapshot } } });
    mocks.refresh.mockResolvedValue(snapshot);
    mocks.match.mockResolvedValue(snapshot.keyPoints.map(point => ({ pointId: point.id, themeId: null })));
    mocks.cluster.mockImplementation(candidates => parseClusters({
      groups: (allSingleton ? [['a'], ['b'], ['c']] : [['a', 'b'], ['c']])
        .map(candidateIds => ({ title: '主题', semanticSummary: '共同语义', candidateIds })), ungroupedIds: [],
    }, candidates));
    await expect(advanceGraph('user', operationId)).resolves.toMatchObject({ stage: 'completed' });
    const plan = mocks.cache.mock.calls.find(call => call[3] === 'plan')![4].plan;
    expect(plan.themes).toHaveLength(allSingleton ? 0 : 1);
    expect(plan.nodes).toHaveLength(3);
    expect(plan.nodes.filter((node: { themeId: string | null }) => node.themeId === null)).toHaveLength(allSingleton ? 3 : 1);
    expect(plan.hasCluster).toBe(true);
    expect(mocks.commit).toHaveBeenCalledTimes(1);
    expect(mocks.fail).not.toHaveBeenCalled();
  });
  it('reuses valid matching and clustering outputs after a plan save failed', async () => {
    mocks.claim.mockResolvedValue({ ...lease, cachedMatches: { context: [], matches: [{ pointId: 'a', themeId: null }] },
      attempt: { ...lease.attempt, result: { groups: [], ungroupedIds: ['a'] } } });
    await advanceGraph('user', operationId);
    expect(mocks.match).not.toHaveBeenCalled(); expect(mocks.cluster).not.toHaveBeenCalled();
    expect(mocks.cache.mock.calls.map(call => call[3])).toEqual(['plan']);
  });
  it('preserves saved notes on a classification transport failure', async () => {
    mocks.match.mockRejectedValue(new GraphAnalysisError('AI_TIMEOUT'));
    await advanceGraph('user', operationId);
    expect(mocks.fail).toHaveBeenCalledWith('user', operationId, lease, 'AI_TIMEOUT'); expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('logs the failed cluster rule without logging the model payload or candidate IDs', async () => {
    mocks.cluster.mockImplementation(candidates => parseClusters({
      groups: [], ungroupedIds: ['private-model-output'],
    }, candidates));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await advanceGraph('user', operationId);
      expect(log.mock.calls.map(([entry]) => JSON.parse(entry))).toEqual([{
        level: 'error', event: 'GRAPH_CLUSTER_VALIDATION_FAILED', route: '/api/operations/:operationId/graph',
        errorType: 'AI_FATAL', failureCode: 'GRAPH_INVALID_RESPONSE', validationRule: 'unknown_candidate_id', candidateCount: 1,
      }]);
      expect(mocks.fail).toHaveBeenCalledWith('user', operationId, lease, 'GRAPH_CLUSTER_VALIDATION:unknown_candidate_id');
      expect(mocks.commit).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
  it('passes the last saved failure into a single new clustering call', async () => {
    mocks.claim.mockResolvedValue({ ...lease, cachedMatches: { context: [], matches: [{ pointId: 'a', themeId: null }] },
      attempt: { ...lease.attempt, previousErrorCode: 'GRAPH_CLUSTER_VALIDATION:group_too_small' } });
    await advanceGraph('user', operationId);
    expect(mocks.match).not.toHaveBeenCalled();
    expect(mocks.cluster).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: 'a' })], 'GRAPH_CLUSTER_VALIDATION:group_too_small');
    expect(mocks.commit).toHaveBeenCalledTimes(1);
  });
  it('keeps the existing failure flow before the SQL migration is applied', async () => {
    mocks.claim.mockResolvedValue({ ...lease, attempt: { ...lease.attempt, previousErrorCode: undefined } });
    mocks.cluster.mockImplementation(candidates => parseClusters({ groups: [], ungroupedIds: [] }, candidates));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await advanceGraph('user', operationId);
      expect(mocks.fail).toHaveBeenCalledWith('user', operationId, expect.anything(), 'GRAPH_INVALID_RESPONSE');
    } finally {
      log.mockRestore();
    }
  });
  it('does not commit after another executor takes over', async () => {
    mocks.cache.mockResolvedValue(false); await advanceGraph('user', operationId); expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('does not turn successful processing into failure if compaction is interrupted', async () => {
    mocks.cleanup.mockRejectedValue(new Error('cleanup failure')); await advanceGraph('user', operationId); expect(mocks.fail).not.toHaveBeenCalled();
  });
  it('replans after relocation under the same lease without rerunning semantic analysis', async () => {
    mocks.commit.mockResolvedValueOnce('RELOCATION_CHANGED').mockResolvedValueOnce('COMMITTED');
    await advanceGraph('user', operationId);
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(mocks.commit.mock.calls).toEqual([['user', operationId, lease], ['user', operationId, lease]]);
    expect(mocks.cache.mock.calls.map(call => call[3])).toEqual(['matches', 'cluster', 'plan', 'plan']);
    expect(mocks.match).toHaveBeenCalledTimes(1);
    expect(mocks.cluster).toHaveBeenCalledTimes(1);
    expect(mocks.fail).not.toHaveBeenCalled();
  });
  it('records a failed attempt after a second relocation rejection', async () => {
    mocks.commit.mockResolvedValue('RELOCATION_CHANGED');
    await advanceGraph('user', operationId);
    expect(mocks.commit).toHaveBeenCalledTimes(2);
    expect(mocks.fail).toHaveBeenCalledWith('user', operationId, lease, 'GRAPH_CONTEXT_CHANGED');
  });
  it('does not replan when another executor changed the task version', async () => {
    mocks.commit.mockResolvedValue('TASK_VERSION_CHANGED');
    await advanceGraph('user', operationId);
    expect(mocks.commit).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
});
