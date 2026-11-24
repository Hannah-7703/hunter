import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCollection, shouldAdvanceOrganization } from '@/lib/workspaceClient';
import type { NoteOperationStatus } from '@/shared/noteOperation';
const operation: NoteOperationStatus = { operationId: 'op', noteId: 'note', stage: 'pending', version: 0, failedStage: null, errorCode: null, retryCount: 0, nextRetryAt: null };
afterEach(() => vi.unstubAllGlobals());
describe('workspace pagination and request-driven retry eligibility', () => {
  it('loads every page and sends the expected account fence', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ items: [{ id: 'one' }], total: 2, offset: 0, nextOffset: 1 }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'two' }], total: 2, offset: 1, nextOffset: null }));
    vi.stubGlobal('fetch', fetch);
    expect(await loadCollection('notes', undefined, 'user-a')).toEqual([{ id: 'one' }, { id: 'two' }]);
    expect(fetch.mock.calls[1][0]).toContain('offset=1');
    expect(fetch.mock.calls[0][1].headers['X-Workspace-User']).toBe('user-a');
  });
  it('rejects looping pagination instead of silently truncating or hanging', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ items: [], total: 1, offset: 0, nextOffset: 0 })));
    await expect(loadCollection('notes')).rejects.toThrow('INVALID_PAGINATION');
  });
  it('never substitutes fixtures for a failed request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'WORKSPACE_UNAVAILABLE' }, { status: 503 })));
    await expect(loadCollection('nodes')).rejects.toMatchObject({ code: 'WORKSPACE_UNAVAILABLE', status: 503 });
  });
  it('resumes pending work but respects saved backoff and exhausted retries', () => {
    expect(shouldAdvanceOrganization(operation, 1000)).toBe(true);
    expect(shouldAdvanceOrganization({ ...operation, stage: 'organized' }, 1000)).toBe(false);
    expect(shouldAdvanceOrganization({ ...operation, errorCode: 'AI_TIMEOUT', nextRetryAt: new Date(2000).toISOString() }, 1000)).toBe(false);
    expect(shouldAdvanceOrganization({ ...operation, errorCode: 'AI_TIMEOUT', nextRetryAt: new Date(500).toISOString() }, 1000)).toBe(true);
    expect(shouldAdvanceOrganization({ ...operation, errorCode: 'AI_TIMEOUT', retryCount: 3, nextRetryAt: null }, 1000)).toBe(false);
  });
});
