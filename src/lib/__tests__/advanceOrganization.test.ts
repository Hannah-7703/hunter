import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ claim: vi.fn(), cache: vi.fn(), commit: vi.fn(), fail: vi.fn(), read: vi.fn(), organize: vi.fn() }));
vi.mock('@/lib/noteOperations', () => ({ claimOrganization: mocks.claim, cacheOrganization: mocks.cache, commitOrganization: mocks.commit, failOrganization: mocks.fail, readNoteOperation: mocks.read }));
vi.mock('@/lib/organizeNote', async original => ({ ...await original<typeof import('@/lib/organizeNote')>(), organizeNote: mocks.organize }));
import { advanceOrganization } from '@/lib/advanceOrganization';
import { OrganizeNoteError } from '@/lib/organizeNote';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const result = { hasSubstance: true, title: '标题', cleanedOriginal: '整理文本', keyPoints: [{ id: `${operationId}:kp:0`, summary: '摘要', detail: '详情' }], emotionInsight: null };
const lease = { claimed: true, leaseToken: 'token', version: 1, original: '原始输入', cachedResult: null };
describe('request-driven organization recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks(); mocks.claim.mockResolvedValue(lease); mocks.cache.mockResolvedValue(true);
    mocks.organize.mockResolvedValue(result); mocks.commit.mockResolvedValue(true);
    mocks.read.mockResolvedValue({ stage: 'organized' }); mocks.fail.mockResolvedValue(undefined);
  });
  it('never calls AI for an unknown operation or an unclaimed lease', async () => {
    mocks.claim.mockResolvedValue(null);
    expect(await advanceOrganization('user', operationId)).toBeNull();
    mocks.claim.mockResolvedValue({ claimed: false });
    await advanceOrganization('user', operationId);
    expect(mocks.organize).not.toHaveBeenCalled(); expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('persists valid AI output before committing the organized note', async () => {
    await advanceOrganization('user', operationId);
    expect(mocks.organize).toHaveBeenCalledWith(operationId, '原始输入');
    expect(mocks.cache.mock.invocationCallOrder[0]).toBeLessThan(mocks.commit.mock.invocationCallOrder[0]);
  });
  it('reuses a persisted valid response rather than requesting AI on save recovery', async () => {
    mocks.claim.mockResolvedValue({ ...lease, cachedResult: result });
    await advanceOrganization('user', operationId);
    expect(mocks.organize).not.toHaveBeenCalled(); expect(mocks.cache).not.toHaveBeenCalled();
    expect(mocks.commit).toHaveBeenCalledTimes(1);
  });
  it('records timeout without committing a success or losing raw input', async () => {
    mocks.organize.mockRejectedValue(new OrganizeNoteError('AI_TIMEOUT'));
    await advanceOrganization('user', operationId);
    expect(mocks.fail).toHaveBeenCalledWith('user', operationId, lease, 'AI_TIMEOUT');
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('cannot commit if another request has taken over before cache persistence', async () => {
    mocks.cache.mockResolvedValue(false);
    await advanceOrganization('user', operationId);
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('marks a failed result transaction for recovery without running AI a second time', async () => {
    mocks.commit.mockRejectedValue(new Error('database unavailable'));
    await advanceOrganization('user', operationId);
    expect(mocks.fail).toHaveBeenCalledWith('user', operationId, lease, 'RESULT_SAVE_FAILED');
    expect(mocks.organize).toHaveBeenCalledTimes(1);
  });
});
