import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: vi.fn(), edit: vi.fn(), read: vi.fn(), retry: vi.fn() }));
vi.mock('@/lib/auth', () => ({ validateSession: mocks.session }));
vi.mock('@/lib/readWorkspace', () => ({ readWorkspaceNote: mocks.read }));
vi.mock('@/lib/noteMutations', async original => ({ ...await original<typeof import('@/lib/noteMutations')>(), editNote: mocks.edit, retryOperation: mocks.retry }));
import { GET, PATCH } from '@/app/api/notes/[noteId]/route';
import { POST } from '@/app/api/operations/[operationId]/retry/route';
import { NoteMutationError } from '@/lib/noteMutations';
const operationId = '734cc890-1b04-4f37-b057-37900e7fac35';
const context = { params: Promise.resolve({ noteId: 'note' }) };
const retryContext = { params: Promise.resolve({ operationId }) };
const edit = { expectedVersion: 2, title: '标题', keyPoints: [{ id: 'point', summary: '摘要', detail: '详情' }], emotionInsight: null };
const request = (body: unknown, user = 'session-user') => new Request('http://localhost/api/notes/note', { method: 'PATCH', headers: { 'X-Workspace-User': user, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
describe('note mutation routes', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue({ userId: 'session-user' }); });
  it('blocks anonymous and stale account writes', async () => {
    mocks.session.mockResolvedValue(null);
    expect((await PATCH(request(edit), context)).status).toBe(401);
    mocks.session.mockResolvedValue({ userId: 'session-user' });
    expect((await PATCH(request(edit, 'old-user'), context)).status).toBe(401);
    expect((await POST(request({ expectedVersion: 2 }, 'old-user'), retryContext)).status).toBe(401);
    expect(mocks.edit).not.toHaveBeenCalled(); expect(mocks.retry).not.toHaveBeenCalled();
  });
  it('scopes reads and edits to the session and rejects raw input changes', async () => {
    mocks.read.mockResolvedValue({ id: 'note', cleanedOriginal: '整理文本' });
    const read = await GET(new Request('http://localhost'), context);
    expect(read.headers.get('Cache-Control')).toBe('no-store'); expect(mocks.read).toHaveBeenCalledWith('session-user', 'note');
    mocks.edit.mockResolvedValue({ contentVersion: 3 });
    expect((await PATCH(request(edit), context)).status).toBe(200);
    expect(mocks.edit).toHaveBeenCalledWith('session-user', 'note', edit);
    expect((await PATCH(request({ ...edit, original: 'override' }), context)).status).toBe(400);
  });
  it('returns conflicts explicitly, hides foreign notes and private errors', async () => {
    mocks.edit.mockResolvedValue(null); expect((await PATCH(request(edit), context)).status).toBe(404);
    mocks.edit.mockRejectedValue(new NoteMutationError('EDIT_VERSION_CONFLICT', 409));
    expect((await PATCH(request(edit), context)).status).toBe(409);
    mocks.edit.mockRejectedValue(new Error('private'));
    const response = await PATCH(request(edit), context); expect(response.status).toBe(503); expect(await response.text()).not.toContain('private');
  });
  it('retries only the specified operation version under the session identity', async () => {
    mocks.retry.mockResolvedValue({ operationId, stage: 'pending' });
    expect((await POST(request({ expectedVersion: 2 }), retryContext)).status).toBe(200);
    expect(mocks.retry).toHaveBeenCalledWith('session-user', operationId, 2);
    expect((await POST(request({ expectedVersion: 2, userId: 'other' }), retryContext)).status).toBe(400);
    mocks.retry.mockResolvedValue(null); expect((await POST(request({ expectedVersion: 2 }), retryContext)).status).toBe(404);
  });
});
